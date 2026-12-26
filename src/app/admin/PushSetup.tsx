"use client";
import { useCallback, useEffect, useState } from "react";
import { pushSubscribe, pushTest, pushUnsubscribe } from "./push";

type State = "checking" | "unsupported" | "ios_install" | "denied" | "off" | "on";

const keyBytes = (b64: string) => {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const keyText = (buf: ArrayBuffer | null) => (buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "安卓手机" : /Mac/.test(ua) ? "Mac 电脑" : /Windows/.test(ua) ? "Windows 电脑" : "电脑";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return `${device} ${browser}`.trim();
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const RESYNC_KEY = "ks_push_synced";
const DAY = 86_400_000;

async function registration() {
  return navigator.serviceWorker.register("/sw.js", { scope: "/admin" });
}

/**
 * Lets a staff phone or computer be told about new orders even when the page
 * is closed. `banner` shows only when there is something to do; the full form
 * in the settings also shows the state and lets the device be switched off.
 */
export default function PushSetup({ vapidKey, banner }: { vapidKey: string; banner?: boolean }) {
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const check = useCallback(async (): Promise<State> => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      return isIos() && !standalone() ? "ios_install" : "unsupported";
    }
    if (Notification.permission === "denied") return "denied";
    const reg = await registration();
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return "off";
    // The site's key changed (a restore, a move to another server): the old subscription is dead.
    if (keyText(sub.options.applicationServerKey) !== vapidKey) {
      await sub.unsubscribe();
      return "off";
    }
    // Tell the server again now and then, in case it lost this device.
    const last = Number(localStorage.getItem(RESYNC_KEY) ?? 0);
    if (Date.now() - last > DAY) {
      const r = await pushSubscribe(sub.toJSON(), deviceLabel());
      if (r.ok) localStorage.setItem(RESYNC_KEY, String(Date.now()));
    }
    return "on";
  }, [vapidKey]);

  useEffect(() => {
    let live = true;
    check().then((s) => { if (live) setState(s); }).catch(() => { if (live) setState("unsupported"); });
    return () => { live = false; };
  }, [check]);

  async function enable() {
    setBusy(true);
    setMsg("");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setState(perm === "denied" ? "denied" : "off");
        return;
      }
      const reg = await registration();
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidKey) });
      const saved = await pushSubscribe(sub.toJSON(), deviceLabel());
      if (!saved.ok) {
        await sub.unsubscribe();
        setMsg("没有开成，请再试一次。");
        return;
      }
      localStorage.setItem(RESYNC_KEY, String(Date.now()));
      setState("on");
      const t = await pushTest(sub.endpoint);
      setMsg(t.ok ? "已开启。刚发了一条测试通知，看到了就说明没问题。" : "已开启，但测试通知没发出去。过一会儿在“设置”里再点一次“发一条测试”。");
    } catch {
      setMsg("没有开成，请再试一次。");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setMsg("");
    try {
      const sub = await (await registration()).pushManager.getSubscription();
      if (sub) {
        await pushUnsubscribe(sub.endpoint);
        await sub.unsubscribe();
      }
      localStorage.removeItem(RESYNC_KEY);
      setState("off");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setMsg("");
    try {
      const sub = await (await registration()).pushManager.getSubscription();
      const t = sub ? await pushTest(sub.endpoint) : { ok: false };
      setMsg(t.ok ? "发出去了，几秒内应该会响。" : "没发出去。请关掉再重新开启一次。");
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking") return null;
  // Someone who turned notifications down is not nagged on every visit; the settings page still explains how to turn them on.
  if (banner && (state === "on" || state === "unsupported" || state === "denied")) return msg ? <p className="note" role="status" style={{ marginBottom: 10 }}>{msg}</p> : null;

  const body = {
    on: <><b>这台设备会收到新订单通知。</b><span className="note">页面关着、手机锁屏也会响。</span></>,
    off: <><b>新订单来了，让这台设备响一下</b><span className="note">开启后，页面关着、手机锁屏也能收到。每个人在自己的手机上各开一次。</span></>,
    denied: <><b>这台设备把通知关掉了</b><span className="note">请到手机或浏览器的设置里，允许这个网站发通知，再回来刷新。</span></>,
    ios_install: <><b>iPhone 要先把后台加到主屏幕，才能收到新订单通知</b><span className="note">用 Safari 打开这一页，点底部的分享按钮，选“添加到主屏幕”，然后从主屏幕的图标进来，再点“开启通知”。</span></>,
    unsupported: <><b>这个浏览器收不了通知</b><span className="note">请换用 Chrome、Edge 或 Safari。</span></>,
  }[state];

  return (
    <div className="panel push" role="region" aria-label="新订单通知">
      <div className="pushtext">{body}</div>
      <div className="pushacts">
        {state === "off" && <button type="button" className="btn pri" onClick={enable} disabled={busy}>{busy ? "正在开启…" : "开启通知"}</button>}
        {state === "on" && !banner && <>
          <button type="button" className="btn sm" onClick={test} disabled={busy}>发一条测试</button>
          <button type="button" className="btn sm" onClick={disable} disabled={busy}>这台设备不要通知</button>
        </>}
      </div>
      {msg && <p className="note" role="status" style={{ flexBasis: "100%" }}>{msg}</p>}
    </div>
  );
}
