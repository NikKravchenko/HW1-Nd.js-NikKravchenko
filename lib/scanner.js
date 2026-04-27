import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';

const DAY_IN_MS = 1000 * 60 * 60 * 24;

function toFsError(error, target, action) {
  if (error?.code === 'ENOENT') {
    return new Error(`Error: Not found while trying to ${action}: ${target}`);
  }
  if (error?.code === 'EACCES') {
    return new Error(`Error: Permission denied while trying to ${action}: ${target}`);
  }
  return new Error(`Unexpected error while trying to ${action}: ${error.message}`);
}

export class Scanner extends EventEmitter {
  async #collectFiles(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      throw toFsError(error, directory, 'read directory');
    }

    const files = [];
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const nested = await this.#collectFiles(fullPath);
        files.push(...nested);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
    return files;
  }

  async scan(directory) {
    let filePaths = [];
    try {
      filePaths = await this.#collectFiles(directory);
    } catch (error) {
      throw toFsError(error, directory, 'scan directory');
    }

    this.emit('scan-start', { directory, totalFiles: filePaths.length });

    const byTypeMap = new Map();
    const ageBuckets = {
      last7Days: 0,
      last30Days: 0,
      olderThan90Days: 0
    };
    const largestFiles = [];
    let oldestFile = null;
    let totalSize = 0;
    let processed = 0;

    for (const filePath of filePaths) {
      let stats;
      try {
        stats = await fs.stat(filePath);
      } catch (error) {
        throw toFsError(error, filePath, 'read file metadata');
      }

      if (!stats.isFile()) {
        continue;
      }

      processed += 1;
      totalSize += stats.size;

      const extension = path.extname(filePath).toLowerCase() || '(no-ext)';
      const extStat = byTypeMap.get(extension) ?? { count: 0, totalSize: 0 };
      extStat.count += 1;
      extStat.totalSize += stats.size;
      byTypeMap.set(extension, extStat);

      const daysOld = (Date.now() - stats.mtimeMs) / DAY_IN_MS;
      if (daysOld <= 7) {
        ageBuckets.last7Days += 1;
      }
      if (daysOld <= 30) {
        ageBuckets.last30Days += 1;
      }
      if (daysOld > 90) {
        ageBuckets.olderThan90Days += 1;
      }

      largestFiles.push({ path: filePath, size: stats.size });
      largestFiles.sort((a, b) => b.size - a.size);
      if (largestFiles.length > 3) {
        largestFiles.length = 3;
      }

      if (!oldestFile || stats.mtimeMs < oldestFile.mtimeMs) {
        oldestFile = {
          path: filePath,
          mtimeMs: stats.mtimeMs
        };
      }

      this.emit('file-found', {
        path: filePath,
        size: stats.size,
        mtime: stats.mtime,
        processed,
        total: filePaths.length
      });
    }

    const byType = [...byTypeMap.entries()]
      .map(([extension, value]) => ({
        extension,
        count: value.count,
        totalSize: value.totalSize
      }))
      .sort((a, b) => b.totalSize - a.totalSize);

    const result = {
      directory,
      totalFiles: processed,
      totalSize,
      byType,
      ageBuckets,
      largestFiles,
      oldestFile: oldestFile
        ? {
            path: oldestFile.path,
            mtime: new Date(oldestFile.mtimeMs),
            daysOld: Math.floor((Date.now() - oldestFile.mtimeMs) / DAY_IN_MS)
          }
        : null
    };

    this.emit('scan-complete', result);
    return result;
  }
}
