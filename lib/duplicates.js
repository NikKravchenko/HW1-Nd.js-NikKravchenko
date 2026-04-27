import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

function toFsError(error, target, action) {
  if (error?.code === 'ENOENT') {
    return new Error(`Error: Not found while trying to ${action}: ${target}`);
  }
  if (error?.code === 'EACCES') {
    return new Error(`Error: Permission denied while trying to ${action}: ${target}`);
  }
  return new Error(`Unexpected error while trying to ${action}: ${error.message}`);
}

export class DuplicateFinder extends EventEmitter {
  async #collectFiles(directory) {
    let entries;
    try {
      entries = await fsPromises.readdir(directory, { withFileTypes: true });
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

  async #calculateHash(filePath) {
    return new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = fs.createReadStream(filePath);

      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', (error) => reject(toFsError(error, filePath, 'read file stream')));
    });
  }

  async findDuplicates(directory) {
    let filePaths = [];
    try {
      filePaths = await this.#collectFiles(directory);
    } catch (error) {
      throw toFsError(error, directory, 'scan directory');
    }

    this.emit('scan-start', { directory, totalFiles: filePaths.length });

    const hashMap = new Map();
    let processed = 0;

    for (const filePath of filePaths) {
      let stats;
      try {
        stats = await fsPromises.stat(filePath);
      } catch (error) {
        throw toFsError(error, filePath, 'read file metadata');
      }

      if (!stats.isFile()) {
        continue;
      }

      const hash = await this.#calculateHash(filePath);
      const files = hashMap.get(hash) ?? [];
      files.push({ path: filePath, size: stats.size });
      hashMap.set(hash, files);

      processed += 1;
      this.emit('file-processed', {
        path: filePath,
        processed,
        total: filePaths.length
      });
    }

    const groups = [];
    let totalWastedSpace = 0;

    for (const [hash, files] of hashMap.entries()) {
      if (files.length <= 1) {
        continue;
      }

      const wastedSpace = files[0].size * (files.length - 1);
      totalWastedSpace += wastedSpace;

      groups.push({
        hash,
        files,
        fileSize: files[0].size,
        wastedSpace
      });
    }

    groups.sort((a, b) => b.wastedSpace - a.wastedSpace);

    const result = {
      directory,
      totalFiles: processed,
      groups,
      totalWastedSpace
    };

    this.emit('duplicates-found', result);
    return result;
  }
}
