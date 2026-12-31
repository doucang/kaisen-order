"use client";
import { useRef, useState } from "react";

interface Texts { pick: string; sending: string; tooBig: string; badImage: string; slow: string; late: string; fail: string }

/** Phone screenshots and photos are made smaller in the browser first; this also turns an iPhone's HEIC into a JPEG. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1_500_000 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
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

/** "Upload my payment screenshot" on the order page. Sending one also tells the shop the order has been paid. */
export default function ReceiptUpload({ store, token, texts, primary }: { store: string; token: string; texts: Texts; primary: boolean }) {
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.append("store", store);
      body.append("token", token);
      body.append("file", await shrink(file), "receipt.jpg");
      const res = await fetch("/api/receipt", { method: "POST", body });
      if (res.ok) return window.location.reload();
      const code = ((await res.json().catch(() => ({}))) as { error?: string }).error;
      setError(code === "too_big" ? texts.tooBig : code === "bad_image" ? texts.badImage : code === "slow_down" ? texts.slow : code === "bad_status" ? texts.late : texts.fail);
    } catch {
      setError(texts.fail);
    }
    if (input.current) input.current.value = "";
    setBusy(false);
  };
  return (
    <div style={{ marginTop: 10 }}>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void send(e.target.files?.[0])} />
      <button type="button" className={primary ? "btn pri block" : "btn block"} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? texts.sending : texts.pick}
      </button>
      {error && <p className="err" role="alert" style={{ marginTop: 8 }}>{error}</p>}
    </div>
  );
}
