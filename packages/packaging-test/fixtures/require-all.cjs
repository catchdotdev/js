// Every entry, loaded with require(), as a CommonJS app loads its dependencies.
const entries = Object.keys(require('./entries.json'));
const found = {};
for (const entry of entries) found[entry] = Object.keys(require(entry)).sort();
console.log(JSON.stringify(found));
