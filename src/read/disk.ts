import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isWanted, READ_LIMITS } from './files.js';
import type { SourceFile } from './findings.js';

/** The source files in a folder on this computer. `left` counts those over the limits. Follows no links. */
export function readFolder(folder: string): { files: SourceFile[]; left: number } {
  const files: SourceFile[] = [];
  let left = 0;
  let bytes = 0;
  const walk = (inner: string) => {
    for (const entry of readdirSync(join(folder, inner), { withFileTypes: true })) {
      const path = inner ? `${inner}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        // Whatever such a folder holds, it is nothing for the reader.
        if (isWanted(`${path}/package.json`)) walk(path);
      } else if (entry.isFile() && isWanted(path)) {
        const { size } = statSync(join(folder, path));
        bytes += size;
        if (size > READ_LIMITS.fileBytes || bytes > READ_LIMITS.bytes || files.length >= READ_LIMITS.files)
          left++;
        else files.push({ path, text: readFileSync(join(folder, path), 'utf8') });
      }
    }
  };
  walk('');
  return { files, left };
}
