import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { importProjectConfig, validatePackage } from '../src/package';

const path = process.argv[2];
if (!path) {
    process.stderr.write('Usage: npx tsx scripts/validate-package.ts <map.rmw|map.rmpmap>\n');
    process.exitCode = 2;
} else {
    try {
        const bytes = await readFile(resolve(path));
        const blob = new Blob([bytes]);
        const project = bytes[0] === 0x50 && bytes[1] === 0x4b ? undefined : await importProjectConfig(blob);
        const report = project
            ? {
                  valid: true,
                  errors: [],
                  warnings: [],
                  editable: true,
                  name: project.name,
                  tileCount: project.tiles.length,
              }
            : await validatePackage(blob);
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        process.exitCode = report.valid ? 0 : 1;
    } catch (error) {
        process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
        process.exitCode = 1;
    }
}
