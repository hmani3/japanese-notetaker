const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(process.cwd());
const outDir = path.join(rootDir, '.test-dist');
const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');

if (fs.existsSync(outDir)) {
  fs.rmSync(outDir, { recursive: true, force: true });
}

execFileSync(process.execPath, [tscBin, '-p', 'tsconfig.test.json'], {
  cwd: rootDir,
  stdio: 'inherit',
});

const compiledTestsDir = path.join(outDir, 'tests');
const testFiles = fs
  .readdirSync(compiledTestsDir)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join(compiledTestsDir, f));

if (testFiles.length === 0) {
  throw new Error('No compiled test files found in .test-dist/tests');
}

execFileSync(process.execPath, ['--test', ...testFiles], {
  cwd: rootDir,
  stdio: 'inherit',
});
