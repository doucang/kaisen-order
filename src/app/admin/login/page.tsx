import { redirect } from "next/navigation";
import { getSession } from "../../lib/session";
import { login } from "../actions";

export const dynamic = "force-dynamic";

export default async function Login({ searchParams }: PageProps<"/admin/login">) {
  const s = await getSession();
  if (s) redirect(s.role === "driver" ? "/driver" : "/admin");
  const { err } = await searchParams;
  return (
    <main className="wrap" style={{ maxWidth: 380 }}>
      <h1>店员登录</h1>
      {err === "pin" && <p className="banner">密码不对。</p>}
      {err === "locked" && <p className="banner">试错太多次，请 10 分钟后再试。</p>}
      <form action={login}>
        <label className="field"><span>密码（数字）</span>
          <input name="pin" type="password" inputMode="numeric" autoComplete="current-password" pattern="\d{4,8}" required autoFocus />
        </label>
        <button className="btn pri block" style={{ marginTop: 14 }}>登录</button>
      </form>
    </main>
  );
}
