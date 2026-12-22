const form = document.querySelector("#passwordForm"), error = document.querySelector("#error"), submit = document.querySelector("#submit");
if (location.search) history.replaceState(null, "", location.pathname);
const status = await fetch("/api/auth/status", { cache: "no-store" }).then((response) => response.json());
if (!status.user) location.replace("/login.html");
if (status.user && !status.user.mustChangePassword) {
  document.querySelector("#passwordHeading").textContent = "修改登录密码";
  document.querySelector("#passwordHint").textContent = "新密码生效后，原有登录会话将全部失效并重新登录当前浏览器。";
  submit.textContent = "保存新密码";
}
form.addEventListener("submit", async (event) => {
  event.preventDefault(); error.textContent = "";
  const data = Object.fromEntries(new FormData(form));
  if (data.newPassword !== data.confirmPassword) { error.textContent = "两次输入的新密码不一致"; return; }
  submit.disabled = true;
  try {
    const response = await fetch("/api/auth/change-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    if (!response.ok) throw Error(await response.text());
    location.replace("/");
  } catch (reason) { error.textContent = reason.message; submit.disabled = false; }
});
submit.disabled = false;
document.querySelector("#logout").onclick = async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  location.replace("/login.html");
};
