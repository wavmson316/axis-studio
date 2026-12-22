const form = document.querySelector("#authForm"), error = document.querySelector("#error"), success = document.querySelector("#success"), submit = document.querySelector("#submit");
if (location.search) history.replaceState(null, "", location.pathname);
let register = false;
const status = await fetch("/api/auth/status", { cache: "no-store" }).then((response) => response.json());
if (status.user) location.replace(status.user.mustChangePassword ? "/password.html" : "/");
document.querySelector("#defaultAdminHint").hidden = !status.defaultAdminPending;
if (!status.allowRegistration) document.querySelector("#registerTab").hidden = true;

function setMode(next) {
  register = next;
  document.querySelector("#defaultAdminHint").hidden = register || !status.defaultAdminPending;
  for (const input of form.querySelectorAll("input")) {
    input.required = input.name === "password" || (input.name === "username" ? !register : register);
  }
  document.querySelector("#loginTab").classList.toggle("active", !register);
  document.querySelector("#registerTab").classList.toggle("active", register);
  for (const id of ["emailField", "nameField", "deptField", "confirmField"]) document.getElementById(id).hidden = !register;
  document.querySelector("#identityLabel").textContent = register ? "登录账号" : "账号或邮箱";
  form.querySelector("label:has([name=username])").hidden = register;
  document.querySelector("#heading").textContent = register ? "申请团队账号" : "登录工作台";
  document.querySelector("#hint").textContent = register ? "使用公司邮箱提交申请。账号在管理员批准前不能访问任何项目数据。" : "管理员创建的账号，或经管理员批准的注册邮箱均可登录。";
  submit.textContent = register ? "提交注册申请" : "登录";
  form.password.autocomplete = register ? "new-password" : "current-password";
  form.password.minLength = register ? 8 : 5;
  error.textContent = ""; success.textContent = "";
  form.reset();
}
document.querySelector("#loginTab").onclick = () => setMode(false);
document.querySelector("#registerTab").onclick = () => setMode(true);
form.addEventListener("submit", async (event) => {
  event.preventDefault(); error.textContent = ""; success.textContent = "";
  const data = Object.fromEntries(new FormData(form));
  if (register && data.password !== data.confirm) { error.textContent = "两次输入的密码不一致"; return; }
  submit.disabled = true;
  try {
    const response = await fetch(register ? "/api/auth/register" : "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(register ? { email: data.email, name: data.name, department: data.department, password: data.password } : { username: data.username, password: data.password }),
    });
    if (!response.ok) throw Error(await response.text());
    const result = await response.json();
    if (register) {
      setMode(false); form.username.value = data.email; success.textContent = `${result.message}。管理员批准后可用 ${data.email} 登录。`;
    } else location.replace(result.user.mustChangePassword ? "/password.html" : "/");
  } catch (reason) { error.textContent = reason.message; }
  finally { submit.disabled = false; }
});
submit.disabled = false;
