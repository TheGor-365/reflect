"use strict";
/**
 * Explicit deterministic packaging for the separate Firebase codebase.
 * Copies vetted Node-only modules into the Functions source directory,
 * so Cloud Build never relies on parent paths absent from deployment ZIP.
 * No credential files, fixtures or user content are copied.
 */
const fs = require("node:fs");
const path = require("node:path");

const source = path.resolve(__dirname, "../../ai");
const target = path.resolve(__dirname, "../functions/lib");
const ALLOWED = Object.freeze([
  "policy.cjs", "xaiContract.cjs", "xaiCost.cjs", "interactionContract.cjs",
  "xaiProviderAdapter.cjs", "hostedBudget.cjs", "hostedHandler.cjs",
  "aiTurnRecovery.cjs", "recommendationProvenance.cjs",
  "recommendationProvenanceKeyring.cjs", "providerSessionContext.cjs",
  "interactionModes.cjs", "ownerEvidenceV2.cjs", "interactionEvidenceV2.cjs", "contextLevels.cjs"
]);
fs.mkdirSync(target, { recursive: true, mode: 0o755 });
for (const filename of ALLOWED) {
  const input = path.join(source, filename);
  const info = fs.lstatSync(input);
  if (!info.isFile() || info.isSymbolicLink()) throw Error("Invalid source module");
  fs.copyFileSync(input, path.join(target, filename));
}
for (const item of fs.readdirSync(target)) {
  if (!ALLOWED.includes(item)) throw Error("Unexpected packaged module");
}
// Preserve relative ../privacy imports from packaged lib modules.
const PRIVACY_ALLOWED=["accountRevocationFence.cjs","providerAdmission.cjs"];
const privacyTarget=path.resolve(target,"../privacy");
fs.mkdirSync(privacyTarget,{recursive:true,mode:0o755});
if(!fs.lstatSync(privacyTarget).isDirectory()||fs.lstatSync(privacyTarget).isSymbolicLink()) throw Error("Invalid privacy target");
for(const filename of PRIVACY_ALLOWED){
  const input=path.resolve(source,"../privacy",filename);
  const info=fs.lstatSync(input);
  if(!info.isFile()||info.isSymbolicLink())throw Error("Invalid privacy source module");
  fs.copyFileSync(input,path.join(privacyTarget,filename));
}
if(fs.readdirSync(privacyTarget).some(item=>!PRIVACY_ALLOWED.includes(item))) throw Error("Unexpected packaged privacy module");
process.stdout.write("Reflect hosted AI library prepared (source-only, no secrets).\n");
