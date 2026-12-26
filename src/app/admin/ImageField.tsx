"use client";
import { useRef, useState } from "react";

const ERR: Record<string, string> = {
  too_big: "这张照片太大了，请换一张小一点的。",
  bad_image: "这张图片打不开，请换一张 JPG 或 PNG 的照片。",
  signin: "登录过期了，请重新登录后再传。",
  slow_down: "传得太频繁了，请过几分钟再试。",
};

/** Shrink a phone photo in the browser first, so a 10 MB picture does not travel over mobile data. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1_500_000) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.88));
    return out ?? file;
  } catch {
    return file; // the server will have a go at it
  }
}

async function upload(file: File): Promise<{ url?: string; error?: string }> {
  const body = new FormData();
  body.append("file", await shrink(file), "photo.jpg");
  try {
    const res = await fetch("/api/admin/upload", { method: "POST", body });
    return await res.json();
  } catch {
    return { error: "network" };
  }
}

/**
 * A photo in a form: shows the current one, lets the owner take or choose
 * another, and puts its address in a hidden field (one per photo when `max`
 * is more than one) for the form to save.
 */
export default function ImageField({ name, initial, max = 1, label }: { name: string; initial: string[]; max?: number; label: string }) {
  const [list, setList] = useState(initial.filter(Boolean));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setMsg("");
    let next = max === 1 ? [] : [...list];
    for (const f of Array.from(files).slice(0, max === 1 ? 1 : max - next.length)) {
      const r = await upload(f);
      if (r.url) next = [...next, r.url];
      else setMsg(ERR[r.error ?? ""] ?? "没有传上去，请检查网络后再试。");
    }
    setList(next);
    setBusy(false);
    if (input.current) input.current.value = "";
  }

  return (
    <div className="imgfield">
      <span className="imglabel">{label}</span>
      {/* An empty value is still sent, so that taking the last photo away is saved too. */}
      {list.length === 0 && <input type="hidden" name={name} value="" />}
      <div className="imgs">
        {list.map((src) => (
          <div className="imgthumb" key={src}>
            <input type="hidden" name={name} value={src} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt="" />
            <button type="button" className="btn sm" onClick={() => setList(list.filter((x) => x !== src))}>拿掉</button>
          </div>
        ))}
        {list.length < max && (
          <label className="btn sm imgadd">{busy ? "正在上传…" : list.length && max === 1 ? "换一张" : max === 1 ? "拍照或选照片" : "加照片"}
            <input ref={input} type="file" accept="image/*" multiple={max > 1} hidden disabled={busy} onChange={(e) => pick(e.target.files)} />
          </label>
        )}
        {list.length >= max && max === 1 && (
          <label className="btn sm imgadd">{busy ? "正在上传…" : "换一张"}
            <input ref={input} type="file" accept="image/*" hidden disabled={busy} onChange={(e) => pick(e.target.files)} />
          </label>
        )}
      </div>
      {msg && <p className="note" role="alert" style={{ color: "var(--red)" }}>{msg}</p>}
      {list.length > 0 && <p className="note">选好后要按下面的“保存”才会生效。</p>}
    </div>
  );
}
