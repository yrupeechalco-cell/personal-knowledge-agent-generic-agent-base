import { ChevronDown, ChevronRight, ImageIcon, LoaderCircle } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useLocalization } from "./localization";
import { vaultImageFormat } from "./vaultImageFormat";

interface VaultImageProps {
  path: string;
  alias?: string;
  read(path: string): Promise<Uint8Array>;
}

const invalid = "图片格式无效或尺寸过大。";
const denied = "请先重新选择本地 Markdown 知识库";
const unavailable = "无法读取本地图片，请检查路径、排除规则及 8 MiB 大小限制。";

export function VaultImage({ path, alias, read }: VaultImageProps) {
  const { t } = useLocalization();
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = useRef("");
  const request = useRef(0);
  const width = alias && /^(\d{1,4})(?:x\d{1,4})?$/.exec(alias);
  const label = alias && !width ? alias : path.split("/").at(-1) || path;

  function release() {
    request.current++;
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = "";
  }
  useLayoutEffect(() => release, []);

  async function toggle() {
    if (source) {
      release();
      setSource("");
      return;
    }
    const id = ++request.current;
    setBusy(true);
    setError("");
    try {
      const bytes = await read(path);
      if (id !== request.current) return;
      const format = vaultImageFormat(path, bytes);
      if (!format) {
        setError(invalid);
        return;
      }
      url.current = URL.createObjectURL(new Blob([bytes.slice()], { type: format.type }));
      setSource(url.current);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (id === request.current) setError(message === denied ? denied : unavailable);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  const action = busy ? t("读取图片") : source ? t("收起图片") : t("查看图片");
  return (
    <span className="local-picture">
      <button type="button" title={path} aria-label={action + ": " + path} aria-expanded={Boolean(source)}
        disabled={busy} onClick={toggle}>
        {busy ? <LoaderCircle size={15} /> : <ImageIcon size={15} />}
        <span>{label}</span>
        {source ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {error ? <span role="status">{t(error)}</span> : null}
      {source ? <img alt={label} decoding="async" src={source} width={width ? Number(width[1]) || undefined : undefined}
        onError={() => { release(); setSource(""); setError(invalid); }} /> : null}
    </span>
  );
}
