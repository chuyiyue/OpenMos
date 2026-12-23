import assert from 'node:assert/strict';
function safeId(id){return id.toLowerCase().replace(/[^a-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'')||'id'}
function containsSecret(value){const s=typeof value==='string'?value:JSON.stringify(value);return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{12,}|(?:password|secret|token)\s*[\"']?\s*[:=]\s*[\"']?[^\s,}\"']{3,}/i.test(s)}
const REPO_DOMAINS=['memory','soul','skill','mcp','agents','groups','memory_groups','apis'];
assert.equal(safeId('Mem / A'), 'mem-a');
assert.equal(containsSecret('ghp_abcdefghijklmnopqrstuvwxyz'), true);
assert.equal(containsSecret('-----BEGIN PRIVATE KEY-----'), true);
assert.equal(containsSecret({name:'safe',token:'abc12345secret'}), true);
assert.equal(containsSecret({name:'safe',description:'ordinary text'}), false);
assert.deepEqual(REPO_DOMAINS,['memory','soul','skill','mcp','agents','groups','memory_groups','apis']);
console.log(`repo-storage vectors: 6 passed, 0 failed`);
