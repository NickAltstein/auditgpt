# Release Checklist — `auditgpt@1.2.0`

**Status:** Prepared on `main`, awaiting owner approval before publishing. Do **not** run `npm publish` or push tags without explicit approval.

---

## 1. Version Consistency Check

| Location | Expected | Verified Value |
| --- | --- | --- |
| `package.json` (`version`) | `1.2.0` | `1.2.0` |
| `node bin/auditgpt.js --version` | `1.2.0` | `1.2.0` |
| `package.json` (`engines.node`) | `>=20` | `>=20` |
| `README.md` (Node requirement & version notes) | `>= 20`, `1.2.0` on `main` | Verified |
| `CHANGELOG.md` | `[1.2.0]` entry | Verified |

---

## 2. Package Contents Review (`npm pack --dry-run`)

Verified output (`6` files, zero runtime `dependencies`, Reliability Lab intentionally excluded from the published npm bundle):

```text
LICENSE                1.1 kB
README.md             ~22 kB
auditgpt.config.yaml   1.5 kB
auditgpt.schema.json   4.5 kB
bin/auditgpt.js      683.4 kB
package.json           1.4 kB
```

- Zero secrets, zero `.env`, zero `lab-results/` or `build/` artifacts in the tarball.

---

## 3. Pre-Publish Verification Gates

Run all of the following on a clean working tree before publishing:

```bash
npm run build
node verify/discipline.mjs
./demo.sh
npm test                          # expects 56 Node tests + 5 example checks
npm run lab:manifest -- --check   # expects 50 == 50
node scripts/seal.mjs --verify    # expects 9 files match
npm pack --dry-run                # confirm 6 files, no extraneous files
```

---

## 4. Publish Command (STOP — Owner Approval Required)

Once approved by the repository owner:

```bash
# 1. Confirm npm auth
npm whoami

# 2. Publish 1.2.0 to npm (runs prepublishOnly: npm run build && npm test)
npm publish

# 3. Tag and push release
git tag -a v1.2.0 -m "Release auditgpt@1.2.0"
git push origin main --tags
```

After `npm publish` succeeds, update `README.md` and `CHANGELOG.md` to remove the "unreleased" qualifier for `1.2.0`.
