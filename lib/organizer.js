import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const LARGE_FILE_THRESHOLD = 10 * 1024 * 1024;

const CATEGORY_MAP = {
  Documents: ['.pdf', '.docx', '.doc', '.txt', '.md', '.xlsx', '.pptx'],
  Images: ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp'],
  Archives: ['.zip', '.rar', '.tar', '.gz', '.7z'],
  Code: ['.js', '.py', '.java', '.cpp', '.html', '.css', '.json'],
  Videos: ['.mp4', '.avi', '.mkv', '.mov', '.webm'],
  Other: []
};

function toFsError(error, target, action) {
  if (error?.code === 'ENOENT') {
    return new Error(`Error: Not found while trying to ${action}: ${target}`);
  }
  if (error?.code === 'EACCES') {
    return new Error(`Error: Permission denied while trying to ${action}: ${target}`);
  }
  return new Error(`Unexpected error while trying to ${action}: ${error.message}`);
}

async function pathExists(filePath) {
  try {
    await fsPromises.access(filePath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return false;
    }
    throw toFsError(error, filePath, 'access path');
  }
}

function getCategory(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  for (const [category, extensions] of Object.entries(CATEGORY_MAP)) {
    if (extensions.includes(extension)) {
      return category;
    }
  }
  return 'Other';
}

export class Organizer extends EventEmitter {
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

  async #ensureUniqueDestination(directory, originalName) {
    const parsed = path.parse(originalName);
    let candidate = path.join(directory, originalName);
    let index = 1;

    while (await pathExists(candidate)) {
      candidate = path.join(directory, `${parsed.name}(${index})${parsed.ext}`);
      index += 1;
    }

    return candidate;
  }

  async #copyFile(sourcePath, destinationPath, size) {
    if (size >= LARGE_FILE_THRESHOLD) {
      await pipeline(
        fs.createReadStream(sourcePath),
        fs.createWriteStream(destinationPath)
      );
      return;
    }

    await fsPromises.copyFile(sourcePath, destinationPath);
  }

  async organize(sourceDirectory, outputDirectory) {
    let filePaths = [];
    try {
      filePaths = await this.#collectFiles(sourceDirectory);
    } catch (error) {
      throw toFsError(error, sourceDirectory, 'scan source directory');
    }

    for (const category of Object.keys(CATEGORY_MAP)) {
      const targetPath = path.join(outputDirectory, category);
      try {
        await fsPromises.mkdir(targetPath, { recursive: true });
      } catch (error) {
        throw toFsError(error, targetPath, 'create directory');
      }
    }

    this.emit('folders-created', {
      outputDirectory,
      categories: Object.keys(CATEGORY_MAP)
    });

    const summary = {
      sourceDirectory,
      outputDirectory,
      totalFiles: filePaths.length,
      copiedFiles: 0,
      failedFiles: 0,
      totalSize: 0,
      categories: Object.fromEntries(Object.keys(CATEGORY_MAP).map((name) => [name, 0]))
    };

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

      const category = getCategory(filePath);
      const categoryDir = path.join(outputDirectory, category);
      let destinationPath;
      try {
        destinationPath = await this.#ensureUniqueDestination(categoryDir, path.basename(filePath));
      } catch (error) {
        throw toFsError(error, filePath, 'prepare destination path');
      }

      this.emit('copy-start', {
        source: filePath,
        destination: destinationPath,
        category,
        processed: processed + 1,
        total: filePaths.length
      });

      let copySucceeded = false;
      try {
        await this.#copyFile(filePath, destinationPath, stats.size);
        summary.copiedFiles += 1;
        summary.totalSize += stats.size;
        summary.categories[category] += 1;
        copySucceeded = true;
      } catch (error) {
        summary.failedFiles += 1;
        this.emit('copy-error', {
          source: filePath,
          destination: destinationPath,
          category,
          error: toFsError(error, filePath, 'copy file'),
          processed: processed + 1,
          total: filePaths.length
        });
      } finally {
        processed += 1;
      }

      if (copySucceeded) {
        this.emit('copy-complete', {
          source: filePath,
          destination: destinationPath,
          category,
          size: stats.size,
          processed,
          total: filePaths.length
        });
      }
    }

    this.emit('organize-complete', summary);
    return summary;
  }
}
