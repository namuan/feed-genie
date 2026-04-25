const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const sourceDir = path.join(projectRoot, 'node_modules', 'onnxruntime-web', 'dist');
const outputDir = path.join(projectRoot, 'ort');

const files = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm'
];

function main() {
  if (!fs.existsSync(sourceDir)) {
    throw new Error('onnxruntime-web dist directory is missing. Run npm install first.');
  }

  fs.mkdirSync(outputDir, { recursive: true });

  for (const file of files) {
    const sourcePath = path.join(sourceDir, file);
    const outputPath = path.join(outputDir, file);

    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing ONNX runtime asset: ${file}`);
    }

    fs.copyFileSync(sourcePath, outputPath);
  }

  console.error(`Synced ONNX runtime assets to ${path.relative(projectRoot, outputDir)}`);
}

main();
