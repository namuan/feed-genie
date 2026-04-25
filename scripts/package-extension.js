const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const AdmZip = require('adm-zip');

const projectRoot = path.resolve(__dirname, '..');
const outputDir = path.join(projectRoot, 'dist');
const manifestPath = path.join(projectRoot, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const zipName = `feed-genie-v${manifest.version}.zip`;
const zipPath = path.join(outputDir, zipName);

const includePaths = [
  'manifest.json',
  'background',
  'content',
  'icons',
  'offscreen',
  'ort',
  'popup',
  'shared',
  'node_modules/@huggingface/transformers/dist'
];

const requiredNodeModules = [
  'node_modules/@huggingface/transformers/dist',
  'node_modules/onnxruntime-web/dist',
  'node_modules/adm-zip'
];

function assertExists(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Required path is missing: ${relativePath}`);
  }
}

function assertDependenciesInstalled() {
  const missing = requiredNodeModules.filter((relativePath) => !fs.existsSync(path.join(projectRoot, relativePath)));

  if (missing.length) {
    throw new Error(`Missing dependencies required for packaging. Run npm install first. Missing: ${missing.join(', ')}`);
  }
}

function addPath(zip, relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  const stat = fs.statSync(absolutePath);

  if (stat.isDirectory()) {
    zip.addLocalFolder(absolutePath, relativePath);
    return;
  }

  zip.addLocalFile(absolutePath, path.dirname(relativePath), path.basename(relativePath));
}

function resetOutputDir() {
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
}

function main() {
  assertDependenciesInstalled();

  const syncOutput = execFileSync(process.execPath, [path.join(projectRoot, 'scripts', 'sync-ort.js')], {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  });

  if (syncOutput) {
    process.stderr.write(syncOutput);
  }

  includePaths.forEach(assertExists);
  resetOutputDir();

  const zip = new AdmZip();
  includePaths.forEach((relativePath) => addPath(zip, relativePath));
  zip.writeZip(zipPath);

  console.error(`Created ${path.relative(projectRoot, zipPath)}`);
  process.stdout.write(`${zipPath}\n`);
}

main();
