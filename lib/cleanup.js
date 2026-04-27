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

export class Cleanup extends EventEmitter {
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

  async cleanup(directory, olderThanDays, confirmDelete = false) {
    let filePaths = [];
    try {
      filePaths = await this.#collectFiles(directory);
    } catch (error) {
      throw toFsError(error, directory, 'scan directory');
    }

    this.emit('cleanup-start', {
      directory,
      olderThanDays,
      totalFiles: filePaths.length,
      confirmDelete
    });

    const candidates = [];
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

      const daysOld = (Date.now() - stats.mtimeMs) / DAY_IN_MS;
      if (daysOld > olderThanDays) {
        const item = {
          path: filePath,
          size: stats.size,
          mtime: stats.mtime,
          daysOld: Math.floor(daysOld)
        };
        candidates.push(item);
        this.emit('file-found', item);
      }
    }

    const totalSize = candidates.reduce((sum, file) => sum + file.size, 0);

    if (!confirmDelete) {
      const dryRunResult = {
        directory,
        olderThanDays,
        dryRun: true,
        files: candidates,
        totalSize,
        deletedCount: 0,
        freedSpace: 0
      };
      this.emit('cleanup-complete', dryRunResult);
      return dryRunResult;
    }

    let deletedCount = 0;
    let freedSpace = 0;
    for (const file of candidates) {
      try {
        await fs.unlink(file.path);
      } catch (error) {
        throw toFsError(error, file.path, 'delete file');
      }

      deletedCount += 1;
      freedSpace += file.size;
      this.emit('file-deleted', {
        ...file,
        deletedCount,
        total: candidates.length
      });
    }

    const result = {
      directory,
      olderThanDays,
      dryRun: false,
      files: candidates,
      totalSize,
      deletedCount,
      freedSpace
    };

    this.emit('cleanup-complete', result);
    return result;
  }
}
