// Creates .env from .env.example with fresh random secrets and an admin credential pair.
// Refuses to overwrite an existing .env.   node scripts/init-env.ts [--llm-key <key>] [--admin-password <password>]
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hashAdminPassword } from "@aihot/backend/admin/auth";

if (existsSync(".env")) {
  console.error(".env 已经存在，没有覆盖。要重新生成，先把它改名或删掉。");
  process.exit(1);
}
const argValue = (name: string): string => {
  const at = process.argv.indexOf(name);
  return at > 0 ? (process.argv[at + 1] ?? "") : "";
};
const llmKey = argValue("--llm-key");
const providedAdminPassword = argValue("--admin-password");
if (providedAdminPassword && providedAdminPassword.length < 8) {
  console.error("管理员密码至少 8 位。");
  process.exit(1);
}
const adminUsername = "admin";
const adminPassword = providedAdminPassword || randomBytes(12).toString("base64url");
const adminHash = hashAdminPassword(adminPassword);
const configSecret = randomBytes(8).toString("hex");
const text = readFileSync(".env.example", "utf8")
  .replace(/^SESSION_SECRET=$/m, `SESSION_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^IMG_PROXY_SIGN_SECRET=$/m, `IMG_PROXY_SIGN_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${randomBytes(18).toString("hex")}`)
  .replace(/^LLM_API_KEY=$/m, () => `LLM_API_KEY=${llmKey}`)
  .replace(/^ADMIN_USERNAME=.*$/m, () => `ADMIN_USERNAME=${adminUsername}`)
  .replace(/^ADMIN_PASSWORD_HASH=.*$/m, () => `ADMIN_PASSWORD_HASH='${adminHash}'`)
  .replace(/^ADMIN_CONFIG_SECRET=.*$/m, () => `ADMIN_CONFIG_SECRET=${configSecret}`);
writeFileSync(".env", text, { mode: 0o600 });
console.log("已生成 .env。");
console.log(`管理员账号：${adminUsername}，初始密码：${adminPassword}（只显示这一次，请妥善保存；首次登录会导入数据库，之后请在后台“管理员”页新增账号和修改密码）。`);
console.log("配置主密钥 ADMIN_CONFIG_SECRET 已生成（16 位十六进制）。后台地址：/admin/login。");
if (!llmKey) console.log("还差一步：在 .env 里填上 LLM_API_KEY（以及 LLM_BASE_URL、LLM_MODEL，默认是 DeepSeek）。");
