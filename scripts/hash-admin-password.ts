// Prints the salted scrypt hash for ADMIN_PASSWORD_HASH.
// Usage: node scripts/hash-admin-password.ts <新密码>   (or pipe the password on stdin)
import { readFileSync } from "node:fs";
import { hashAdminPassword } from "@aihot/backend/admin/auth";

let password = process.argv[2] ?? "";
if (!password && !process.stdin.isTTY) {
  try {
    password = readFileSync(0, "utf8").trim();
  } catch {
    // Fall through to the usage message.
  }
}
if (!password) {
  console.error("用法：node scripts/hash-admin-password.ts <新密码>（或通过管道把密码从标准输入传入）");
  process.exit(1);
}
if (/[\r\n]/.test(password)) {
  console.error("密码不能包含换行。");
  process.exit(1);
}
if (password.length < 8) {
  console.error("密码至少 8 位。");
  process.exit(1);
}
console.log(hashAdminPassword(password));
