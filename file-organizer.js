#!/usr/bin/env node
import path from 'node:path';
import { Scanner } from './lib/scanner.js';
import { DuplicateFinder } from './lib/duplicates.js';
import { Organizer } from './lib/organizer.js';
import { Cleanup } from './lib/cleanup.js';

const DIVIDER = '----------------------------------------';

function printUsage() {
  console.log(`file-organizer CLI

Usage:
  node file-organizer.js scan <directory>
  node file-organizer.js duplicates <directory>
  node file-organizer.js organize <source-directory> --output <target-directory>
  node file-organizer.js cleanup <directory> --older-than <days> [--confirm]

Examples:
  npm run scan -- ~/Downloads
  npm run duplicates -- ~/Downloads
  npm run organize -- ~/Downloads --output ~/Organized
  npm run cleanup -- ~/Downloads --older-than 90
  npm run cleanup -- ~/Downloads --older-than 90 --confirm`);
}

function parseArguments(tokens) {
  const options = {};
  const positional = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }

    if (token === '--confirm') {
      options.confirm = true;
      continue;
    }

    if (token === '--output' || token === '--older-than') {
      const value = tokens[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for option: ${token}`);
      }
      options[token.slice(2)] = value;
      index += 1;
      continue;
    }

    throw new Error(`Unknown option: ${token}`);
  }

  return { positional, options };
}

function drawProgressBar(current, total, width = 20) {
  if (total <= 0) {
    return `${' '.repeat(width)} 0/0`;
  }
  const progress = Math.min(current / total, 1);
  const filled = Math.round(progress * width);
  const bar = `${'#'.repeat(filled)}${'-'.repeat(width - filled)}`;
  return `${bar} ${current}/${total}`;
}

function renderProgress(prefix, current, total) {
  process.stdout.write(`\r${prefix} ${drawProgressBar(current, total)}`);
  if (current >= total) {
    process.stdout.write('\n');
  }
}

function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(date) {
  return date.toISOString().split('T')[0];
}

function toRelative(baseDir, filePath) {
  return path.relative(baseDir, filePath) || path.basename(filePath);
}

async function runScan(directory) {
  const scanner = new Scanner();

  scanner.on('scan-start', ({ directory: scanDir }) => {
    console.log(`Scanning: ${scanDir}`);
  });

  scanner.on('file-found', ({ processed, total }) => {
    renderProgress('Processing...', processed, total);
  });

  scanner.on('scan-complete', () => {
    console.log('\nScan Results:');
    console.log(DIVIDER);
  });

  const result = await scanner.scan(directory);

  console.log(`Total files: ${result.totalFiles}`);
  console.log(`Total size: ${formatSize(result.totalSize)}`);
  console.log('\nBy File Type:');

  if (result.byType.length === 0) {
    console.log('  (no files)');
  } else {
    for (const item of result.byType) {
      console.log(
        `  ${item.extension.padEnd(10)} ${String(item.count).padStart(4)} files  ${formatSize(item.totalSize)}`
      );
    }
  }

  console.log('\nFile Age:');
  console.log(`  Last 7 days:    ${result.ageBuckets.last7Days} files`);
  console.log(`  Last 30 days:   ${result.ageBuckets.last30Days} files`);
  console.log(`  Older than 90:  ${result.ageBuckets.olderThan90Days} files`);

  console.log('\nLargest files:');
  if (result.largestFiles.length === 0) {
    console.log('  (no files)');
  } else {
    result.largestFiles.forEach((file, index) => {
      console.log(`  ${index + 1}. ${toRelative(directory, file.path)}  ${formatSize(file.size)}`);
    });
  }

  if (result.oldestFile) {
    console.log(
      `\nOldest file: ${toRelative(directory, result.oldestFile.path)} (modified ${result.oldestFile.daysOld} days ago)`
    );
  } else {
    console.log('\nOldest file: (none)');
  }
}

async function runDuplicates(directory) {
  const duplicateFinder = new DuplicateFinder();

  duplicateFinder.on('scan-start', ({ directory: scanDir }) => {
    console.log(`Searching for duplicates in: ${scanDir}`);
  });

  duplicateFinder.on('file-processed', ({ processed, total }) => {
    renderProgress('Calculating hashes...', processed, total);
  });

  const result = await duplicateFinder.findDuplicates(directory);

  console.log(
    `\nFound ${result.groups.length} duplicate groups (${formatSize(result.totalWastedSpace)} wasted):`
  );
  console.log(`\n${DIVIDER}`);

  if (result.groups.length === 0) {
    console.log('No duplicates found.');
    return;
  }

  result.groups.forEach((group, index) => {
    console.log(`Group ${index + 1} (${group.files.length} copies, ${formatSize(group.fileSize)} each):`);
    console.log(`  SHA-256: ${group.hash}`);
    console.log('');
    for (const file of group.files) {
      console.log(`  - ${toRelative(directory, file.path)}`);
    }
    console.log(`\n  Wasted space: ${formatSize(group.wastedSpace)}`);
    console.log(`\n${DIVIDER}`);
  });

  console.log(`Total wasted space: ${formatSize(result.totalWastedSpace)}`);
}

async function runOrganize(sourceDirectory, outputDirectory) {
  const organizer = new Organizer();

  organizer.on('folders-created', ({ categories }) => {
    console.log('Creating folders...');
    for (const category of categories) {
      console.log(`  - ${category}/`);
    }
  });

  organizer.on('copy-complete', ({ processed, total }) => {
    renderProgress('Copying files...', processed, total);
  });

  organizer.on('copy-error', ({ source, error, processed, total }) => {
    renderProgress('Copying files...', processed, total);
    console.error(`\nCopy error for ${source}: ${error.message}`);
  });

  console.log(`Organizing: ${sourceDirectory}`);
  console.log(`Target: ${outputDirectory}\n`);

  const summary = await organizer.organize(sourceDirectory, outputDirectory);

  console.log('\nOrganization complete!');
  console.log('\nSummary:');
  for (const [category, count] of Object.entries(summary.categories)) {
    console.log(`  ${category}: ${count} files -> ${path.join(outputDirectory, category)}`);
  }

  console.log(`\nTotal copied: ${summary.copiedFiles} files (${formatSize(summary.totalSize)})`);
  if (summary.failedFiles > 0) {
    console.log(`Failed: ${summary.failedFiles} files`);
  }
}

function printCleanupPreview(directory, files, totalSize, olderThanDays, confirm) {
  console.log(`Cleanup: ${directory}`);
  console.log(`Looking for files older than ${olderThanDays} days...`);
  console.log(`\nFound ${files.length} files to delete:\n`);
  console.log(DIVIDER);

  if (files.length === 0) {
    console.log('No matching files found.');
  } else {
    const previewLimit = 20;
    const previewFiles = files.slice(0, previewLimit);

    for (const file of previewFiles) {
      console.log(toRelative(directory, file.path));
      console.log(`  Size: ${formatSize(file.size)}`);
      console.log(`  Modified: ${file.daysOld} days ago (${formatDate(file.mtime)})\n`);
    }

    if (files.length > previewLimit) {
      console.log(`... (${files.length - previewLimit} more files)`);
    }
  }

  console.log(DIVIDER);
  console.log(`\nTotal: ${files.length} files (${formatSize(totalSize)})`);

  if (!confirm) {
    console.log('\nDRY RUN MODE: No files were deleted.');
    console.log('To delete files, run again with --confirm.');
  }
}

async function runCleanup(directory, olderThanDays, confirmDelete) {
  const cleanup = new Cleanup();

  cleanup.on('file-deleted', ({ deletedCount, total }) => {
    renderProgress('Deleting...', deletedCount, total);
  });

  const preview = await cleanup.cleanup(directory, olderThanDays, false);
  printCleanupPreview(directory, preview.files, preview.totalSize, olderThanDays, confirmDelete);

  if (!confirmDelete || preview.files.length === 0) {
    return;
  }

  console.log(
    `\nDELETING ${preview.files.length} files (${formatSize(preview.totalSize)}). This action cannot be undone!`
  );

  const result = await cleanup.cleanup(directory, olderThanDays, true);
  console.log(`\nCleanup complete! Deleted: ${result.deletedCount} files (${formatSize(result.freedSpace)} freed)`);
}

async function main() {
  const [, , command, ...rest] = process.argv;

  if (!command || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  const { positional, options } = parseArguments(rest);

  switch (command) {
    case 'scan': {
      if (!positional[0]) {
        throw new Error('Usage: node file-organizer.js scan <directory>');
      }
      await runScan(path.resolve(positional[0]));
      return;
    }
    case 'duplicates': {
      if (!positional[0]) {
        throw new Error('Usage: node file-organizer.js duplicates <directory>');
      }
      await runDuplicates(path.resolve(positional[0]));
      return;
    }
    case 'organize': {
      if (!positional[0] || !options.output) {
        throw new Error(
          'Usage: node file-organizer.js organize <source-directory> --output <target-directory>'
        );
      }
      await runOrganize(path.resolve(positional[0]), path.resolve(options.output));
      return;
    }
    case 'cleanup': {
      if (!positional[0] || !options['older-than']) {
        throw new Error(
          'Usage: node file-organizer.js cleanup <directory> --older-than <days> [--confirm]'
        );
      }

      const olderThanDays = Number(options['older-than']);
      if (!Number.isFinite(olderThanDays) || olderThanDays <= 0) {
        throw new Error('Option --older-than must be a positive number.');
      }

      await runCleanup(path.resolve(positional[0]), olderThanDays, Boolean(options.confirm));
      return;
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
