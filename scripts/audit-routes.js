/*
 * What every route actually asks for, read from the compiled app (`dist/`).
 *
 * The decorators are only as good as the metadata they leave behind, and two mistakes that both a build and a
 * typecheck let through have already reached production here:
 *
 *  - `@UseGuards(RolesGuard)` written under `@Auth()` landed BEFORE JwtAuthGuard, because class decorators
 *    apply bottom-up. RolesGuard then ran with no `request.user` and answered every caller, admins included,
 *    "Access denied: User not authenticated". Eleven controllers were in that state.
 *  - `@Auth(...ORDER_STAFF_ROLES)` spread five roles across a signature that takes a role list and then
 *    counselor switches, so four roles were silently read as permission keys that do not exist, and managers,
 *    support and HR lost a page that was meant to be theirs.
 *
 * Reading the source text cannot see either one: both need the metadata Nest itself reads. Jest cannot load
 * the compiled controllers (several dependencies are ESM-only), so this runs on plain Node.
 *
 *   npm run build && npm run audit:routes
 *
 * Exits non-zero, and names what is wrong, when anything fails.
 */
require('reflect-metadata');
const { readdirSync } = require('node:fs');
const { join, sep } = require('node:path');
const { UserRole } = require('@prisma/client');
// The metadata keys come from the code that writes them, never guessed: a wrong key here reads nothing and
// the audit passes on everything, which is worse than no audit at all.
const {
  COUNSELOR_PERMISSION_KEYS,
  COUNSELOR_MAY_KEY,
} = require('../dist/modules/auth/counselor-permissions');
const { ROLES_KEY } = require('../dist/modules/auth/decorators/roles.decorator');
const { GUARDS_METADATA } = require('@nestjs/common/constants');

const DIST = join(__dirname, '..', 'dist', 'modules');
const GUARDS = GUARDS_METADATA;
const ROLES = ROLES_KEY;
const COUNSELOR_MAY = COUNSELOR_MAY_KEY;

const controllerFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return controllerFiles(full);
    return entry.name.endsWith('.controller.js') ? [full] : [];
  });

const guardNames = (target) =>
  (Reflect.getMetadata(GUARDS, target) || []).map((guard) => guard?.name || String(guard));

const methodsOf = (cls) =>
  Object.getOwnPropertyNames(cls.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => ({ name, fn: cls.prototype[name] }))
    .filter((entry) => typeof entry.fn === 'function');

const problems = [];
const controllers = [];

for (const [name, value] of [
  ['GUARDS_METADATA', GUARDS],
  ['ROLES_KEY', ROLES],
  ['COUNSELOR_MAY_KEY', COUNSELOR_MAY],
]) {
  if (typeof value !== 'string' || value.length === 0)
    problems.push(`${name} could not be read: this audit would check nothing`);
}
if (!Array.isArray(COUNSELOR_PERMISSION_KEYS) || COUNSELOR_PERMISSION_KEYS.length === 0)
  problems.push('COUNSELOR_PERMISSION_KEYS could not be read: this audit would check nothing');

for (const file of controllerFiles(DIST)) {
  const where = file.split(`dist${sep}`)[1].replace(/\\/g, '/');
  let loaded;
  try {
    loaded = require(file);
  } catch (error) {
    problems.push(`${where}: could not be loaded - ${error.message}`);
    continue;
  }
  for (const exported of Object.values(loaded)) {
    if (typeof exported !== 'function') continue;
    if (!Reflect.hasMetadata('path', exported)) continue;
    controllers.push({ where, cls: exported });
  }
}

const knownRoles = new Set(Object.values(UserRole));
const knownSwitches = new Set(COUNSELOR_PERMISSION_KEYS);
let routesChecked = 0;
let rolesEnforced = 0;

for (const { where, cls } of controllers) {
  const classGuards = guardNames(cls);
  const targets = [[`${cls.name} (class)`, cls, classGuards]];
  for (const method of methodsOf(cls)) {
    routesChecked += 1;
    targets.push([`${cls.name}.${method.name}`, method.fn, classGuards.concat(guardNames(method.fn))]);
  }

  for (const [name, target, guards] of targets) {
    const own = guardNames(target);
    const jwtAt = own.indexOf('JwtAuthGuard');
    const rolesAt = own.indexOf('RolesGuard');
    if (jwtAt !== -1 && rolesAt !== -1 && rolesAt < jwtAt)
      problems.push(`${where} ${name}: RolesGuard runs before JwtAuthGuard (${own.join(', ')})`);

    const roles = Reflect.getMetadata(ROLES, target) || [];
    if (roles.length > 0) {
      if (!guards.includes('RolesGuard'))
        problems.push(`${where} ${name}: names roles [${roles.join(', ')}] but no RolesGuard checks them`);
      else rolesEnforced += 1;
      for (const role of roles)
        if (!knownRoles.has(role)) problems.push(`${where} ${name}: "${role}" is not a UserRole`);
    }

    for (const key of Reflect.getMetadata(COUNSELOR_MAY, target) || [])
      if (!knownSwitches.has(key))
        problems.push(`${where} ${name}: "${key}" is not a counselor permission`);
  }
}

if (controllers.length < 40) problems.push(`only ${controllers.length} controllers found: is dist/ up to date?`);

console.log(`controllers ${controllers.length}   routes ${routesChecked}   role checks enforced ${rolesEnforced}`);
if (problems.length === 0) {
  console.log('✓ every route signs the user in before it checks their role, and names only roles and switches that exist');
  process.exit(0);
}
console.error(`\n✗ ${problems.length} problem(s):`);
for (const problem of problems) console.error('  ' + problem);
process.exit(1);
