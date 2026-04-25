const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const AdmZip = require('adm-zip');

const projectRoot = path.resolve(__dirname, '..');
const outputDir = path.join(projectRoot, 'dist');
const unpackedDir = path.join(outputDir, 'unpacked');

function main() {
  const zipPath = execFileSync(process.execPath, [path.join(projectRoot, 'scripts', 'package-extension.js')], {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim();

  if (!zipPath || !fs.existsSync(zipPath)) {
    throw new Error('Package step did not produce a valid zip path.');
  }

  fs.rmSync(unpackedDir, { recursive: true, force: true });
  fs.mkdirSync(unpackedDir, { recursive: true });

  const zip = new AdmZip(zipPath);
  zip.extractAllTo(unpackedDir, true);

  console.error(`Unpacked ${path.relative(projectRoot, zipPath)} to ${path.relative(projectRoot, unpackedDir)}`);
  process.stdout.write(`${unpackedDir}\n`);
}

main();
