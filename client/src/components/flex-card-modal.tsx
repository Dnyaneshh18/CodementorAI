import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Check, Copy, Download, Share2 } from "lucide-react";

export interface FlexCardModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  handle: string;
  title: string;
  statLabel: string;
  statValue: string;
  subtitle?: string;
  accent?: "emerald" | "amber" | "cyan" | "indigo";
}

const ACCENTS = {
  emerald: { primary: "#10b981", glow: "rgba(16, 185, 129, 0.28)" },
  amber: { primary: "#f59e0b", glow: "rgba(245, 158, 11, 0.28)" },
  cyan: { primary: "#06b6d4", glow: "rgba(6, 182, 212, 0.28)" },
  indigo: { primary: "#6366f1", glow: "rgba(99, 102, 241, 0.28)" },
} as const;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function FlexCardModal({
  open,
  onOpenChange,
  handle,
  title,
  statLabel,
  statValue,
  subtitle,
  accent = "emerald",
}: FlexCardModalProps) {
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !canvasEl) return;
    const ctx = canvasEl.getContext("2d");
    if (!ctx) return;

    const W = 960;
    const H = 540;
    canvasEl.width = W;
    canvasEl.height = H;
    const colors = ACCENTS[accent];

    // Background gradient
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#09090b");
    bg.addColorStop(0.55, "#11131a");
    bg.addColorStop(1, "#09090b");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Radial accent glow
    const glow = ctx.createRadialGradient(W * 0.82, H * 0.22, 10, W * 0.82, H * 0.22, 380);
    glow.addColorStop(0, colors.glow);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Outer frame
    drawRoundedRect(ctx, 28, 28, W - 56, H - 56, 26);
    ctx.fillStyle = "rgba(18, 20, 28, 0.85)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.primary;
    ctx.stroke();

    // Brand badge top-left
    ctx.fillStyle = colors.primary;
    ctx.font = "bold 22px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText("CodeMentorAI", 72, 92);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 18px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText("ACHIEVEMENT UNLOCKED", 72, 124);

    // Handle top-right
    const safeHandle = `@${handle.replace(/^@/, "").slice(0, 28)}`;
    ctx.textAlign = "right";
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 22px ui-monospace, SFMono-Regular, Consolas, monospace";
    ctx.fillText(safeHandle, W - 72, 92);
    ctx.textAlign = "left";

    // Achievement Title
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 46px system-ui, -apple-system, Segoe UI, sans-serif";
    const clippedTitle = title.length > 34 ? `${title.slice(0, 33)}…` : title;
    ctx.fillText(clippedTitle, 72, 215);

    // Stat callout pill
    drawRoundedRect(ctx, 72, 265, W - 144, 150, 20);
    ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.stroke();

    ctx.fillStyle = colors.primary;
    ctx.font = "bold 68px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(statValue.slice(0, 24), 108, 355);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 22px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText(statLabel.toUpperCase().slice(0, 42), 108, 392);

    // Subtitle footer
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 20px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.fillText((subtitle || "Verified on CodeMentorAI • Free & Unlimited").slice(0, 68), 72, 472);

    ctx.textAlign = "right";
    ctx.fillStyle = "#64748b";
    ctx.font = "500 18px ui-monospace, SFMono-Regular, Consolas, monospace";
    ctx.fillText(new Date().toISOString().slice(0, 10), W - 72, 472);
    ctx.textAlign = "left";
  }, [open, canvasEl, handle, title, statLabel, statValue, subtitle, accent]);

  const handleDownload = () => {
    if (!canvasEl) return;
    const url = canvasEl.toDataURL("image/png");
    const a = document.createElement("a");
    const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "achievement";
    a.href = url;
    a.download = `codementor-${safeName}.png`;
    a.click();
  };

  const handleCopy = async () => {
    setCopyError(null);
    if (!canvasEl) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvasEl.toBlob(resolve, "image/png"));
      if (!blob || typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        setCopyError("Clipboard image copy isn't supported in this browser — use Download PNG instead.");
        return;
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopyError("Could not copy image to clipboard — please use Download PNG.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="w-5 h-5 text-primary" />
            Share Your Achievement
          </DialogTitle>
          <DialogDescription>
            Zero-cost native Canvas trophy card — download or copy directly as PNG.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-xl overflow-hidden border border-border bg-black">
          <canvas ref={setCanvasEl} width={960} height={540} className="w-full h-auto block" data-testid="flex-card-canvas" />
        </div>

        {copyError && <p className="text-xs text-amber-400">{copyError}</p>}

        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => void handleCopy()} className="gap-2" data-testid="button-flex-copy">
            {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            {copied ? "Copied PNG!" : "Copy Image"}
          </Button>
          <Button onClick={handleDownload} className="gap-2" data-testid="button-flex-download">
            <Download className="w-4 h-4" />
            Download PNG
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
