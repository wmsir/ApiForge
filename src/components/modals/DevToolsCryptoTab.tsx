import { Copy, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import { computeDigestHex, computeHmacSha256Hex, computeMd5 } from "../../utils/cryptoTools";
import { generateQrSvg } from "../../utils/qrCode";

function genUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function DevToolsCryptoTab({ dict, onNotify }: { dict: I18nDict; onNotify: (msg: string) => void }) {
  const [input, setInput] = useState("hello apiforge");
  const [hmacKey, setHmacKey] = useState("secret-key");
  const [hashes, setHashes] = useState({ md5: "", sha1: "", sha256: "", sha512: "", hmac256: "" });
  const [uuids, setUuids] = useState<string[]>(() => Array.from({ length: 5 }, genUuid));
  const [qrText, setQrText] = useState("https://fwpt.cn/apiforge.html");

  useEffect(() => {
    let active = true;
    const md5 = computeMd5(input);
    void Promise.all([
      computeDigestHex("SHA-1", input),
      computeDigestHex("SHA-256", input),
      computeDigestHex("SHA-512", input),
      hmacKey ? computeHmacSha256Hex(hmacKey, input) : Promise.resolve(""),
    ])
      .then(([sha1, sha256, sha512, hmac256]) => {
        if (active) setHashes({ md5, sha1, sha256, sha512, hmac256 });
      })
      .catch(() => {
        if (active) setHashes({ md5, sha1: "", sha256: "", sha512: "", hmac256: "" });
      });
    return () => { active = false; };
  }, [input, hmacKey]);

  const qrUri = useMemo(() => {
    if (!qrText.trim()) return "";
    return `data:image/svg+xml;utf8,${encodeURIComponent(generateQrSvg(qrText.trim(), 4, 2))}`;
  }, [qrText]);

  const copy = (val: string) => {
    if (!val) return;
    void copyTextToClipboard(val).then(() => onNotify(dict.copied));
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-2">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <textarea
            rows={3}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={dict.toolboxHashInput}
            className="p-2 font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
          <div className="space-y-1.5">
            <label className="text-[11px] text-slate-400">HMAC-SHA256 Secret</label>
            <input
              value={hmacKey}
              onChange={(e) => setHmacKey(e.target.value)}
              className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
        </div>
        <div className="space-y-1 font-mono text-[11px]">
          {[
            { label: "MD5", val: hashes.md5 },
            { label: "SHA-1", val: hashes.sha1 },
            { label: "SHA-256", val: hashes.sha256 },
            { label: "SHA-512", val: hashes.sha512 },
            { label: "HMAC-256", val: hashes.hmac256 },
          ].map((row) => (
            <div key={row.label} className="px-2.5 py-1.5 rounded border border-slate-800 bg-slate-950 flex items-center gap-2">
              <span className="w-20 shrink-0 text-indigo-400 font-semibold">{row.label}</span>
              <span className="flex-1 truncate text-slate-200">{row.val || "-"}</span>
              <button type="button" onClick={() => copy(row.val)} className="p-0.5 text-slate-400 hover:text-indigo-300 cursor-pointer">
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="pt-3 border-t border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">UUID v4</span>
            <button
              type="button"
              onClick={() => setUuids(Array.from({ length: 5 }, genUuid))}
              className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-indigo-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /><span>{dict.toolboxGenerate}</span>
            </button>
          </div>
          <div className="space-y-1 font-mono text-[11px]">
            {uuids.map((u) => (
              <div key={u} className="px-2 py-1 rounded border border-slate-800 bg-slate-950 flex items-center justify-between gap-2">
                <span className="text-emerald-300 truncate">{u}</span>
                <button type="button" onClick={() => copy(u)} className="p-0.5 text-slate-400 hover:text-indigo-300 cursor-pointer">
                  <Copy className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <span className="font-semibold text-slate-200">{dict.toolboxQrTitle}</span>
          <input
            value={qrText}
            onChange={(e) => setQrText(e.target.value)}
            placeholder="https://..."
            className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
          {qrUri && (
            <img src={qrUri} alt="QR Code" className="w-32 h-32 rounded border border-slate-700 bg-white p-1" />
          )}
        </div>
      </div>
    </div>
  );
}
