import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { startTerminalSession, type RunRequest, type RunResult } from "@/lib/terminal-session";
import "@xterm/xterm/css/xterm.css";

export interface TerminalControls {
  run: (request: RunRequest) => boolean;
  endInput: () => void;
  stop: () => void;
  clear: () => void;
}

export const InteractiveTerminal = forwardRef<TerminalControls, { onComplete: (result: RunResult | null) => void }>(
  function InteractiveTerminal({ onComplete }, ref) {
    const container = useRef<HTMLDivElement>(null);
    const terminal = useRef<Terminal | null>(null);
    const session = useRef<ReturnType<typeof startTerminalSession> | null>(null);
    const line = useRef("");

    useEffect(() => {
      const term = new Terminal({
        theme: { background: "#0d0d12", foreground: "#e2e2e2", cursor: "#f8f8f2" },
        fontFamily: 'Consolas, "Courier New", monospace',
        fontSize: 14, cursorBlink: true, convertEol: true,
      });
      terminal.current = term;
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(container.current!);
      fit.fit();
      term.writeln("\x1b[38;5;244mReady. Click 'Run' to execute code interactively...\x1b[0m");
      const observer = new ResizeObserver(() => fit.fit());
      observer.observe(container.current!);

      const listener = term.onData((data) => {
        const active = session.current;
        if (!active || data.startsWith("\x1b")) return;
        for (const ch of data.replace(/\r\n/g, "\n")) {
          if (ch === "\x03") active.stop();
          else if (ch === "\x04") active.endInput();
          else if (ch === "\n" || ch === "\r") {
            term.write("\r\n");
            active.input(`${line.current}\n`);
            line.current = "";
          } else if (ch === "\x7f" || ch === "\b") {
            if (line.current) {
              line.current = line.current.slice(0, -1);
              term.write("\b \b");
            }
          } else if (ch >= " " || ch === "\t") {
            line.current += ch;
            term.write(ch);
          }
        }
      });
      return () => {
        // Ask the server to stop and await its acknowledgement before invalidating
        // history. Do not let that old acknowledgement update a new terminal.
        terminal.current = null;
        session.current?.stop();
        session.current = null;
        listener.dispose();
        observer.disconnect();
        term.dispose();
      };
    }, []);

    // Start only from the Run button, never from a render or remount effect.
    useImperativeHandle(ref, () => ({
      run(request) {
        const term = terminal.current;
        if (!term || session.current) return false;
        line.current = "";
        term.reset();
        term.focus();
        term.writeln("\x1b[38;5;14m> Starting execution...\x1b[0m");
        if (request.stdin) term.writeln("\x1b[38;5;244mUsing saved input.\x1b[0m");
        session.current = startTerminalSession(request, (data) => terminal.current?.write(data), (result) => {
          session.current = null;
          onComplete(terminal.current ? result : null);
        });
        return true;
      },
      endInput: () => session.current?.endInput(),
      stop: () => session.current?.stop(),
      clear: () => terminal.current?.reset(),
    }), [onComplete]);

    return <div className="w-full h-full overflow-hidden p-2" ref={container} />;
  }
);
