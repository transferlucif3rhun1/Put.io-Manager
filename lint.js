const acorn = require('acorn');
const fs = require('fs');

const jsFiles = [
  'background.js',
  'content.js', 
  'popup.js',
  'state.js',
  'shared.js',
  'smart_handler.js',
  'idb_store.js',
  'config.js',
  'constants.js'
];

let hasErrors = false;

console.log('\n📋 JavaScript Syntax Check\n');

jsFiles.forEach(file => {
  try {
    const code = fs.readFileSync(file, 'utf-8');
    acorn.parse(code, {
      ecmaVersion: 2022,
      sourceType: 'script',
      allowAwaitOutsideFunction: true
    });
    console.log('✅ ' + file);
  } catch (e) {
    hasErrors = true;
    console.log('❌ ' + file);
    console.log('   Line ' + (e.loc?.line || '?') + ', Column ' + (e.loc?.column || '?') + ': ' + e.message);
  }
});

// Check manifest.json
try {
  JSON.parse(fs.readFileSync('manifest.json', 'utf-8'));
  console.log('✅ manifest.json');
} catch (e) {
  hasErrors = true;
  console.log('❌ manifest.json: ' + e.message);
}

console.log(hasErrors ? '\n❌ Errors found!\n' : '\n✅ All files valid!\n');
process.exit(hasErrors ? 1 : 0);
