export interface RunRequest {
  code: string;
  language: string;
  stdin?: string;
}

export interface RunResult {
  exitCode: number;
  executionTime: number;
}

function connect() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(`${protocol}//${window.location.host}/api/execute-ws`);
}

// One click owns one socket. Error, exit, timeout and close may arrive in any
// order, but only the first terminal event can complete this run.
export function startTerminalSession(
  request: RunRequest,
  write: (text: string) => void,
  onComplete: (result: RunResult) => void,
  openSocket = connect,
) {
  const start = performance.now();
  let socket: WebSocket;
  let finished = false;
  let endedInput = false;
  const pending: string[] = [];
  let timer = setTimeout(() => finish(1, "No response from execution server."), 65_000);

  function finish(exitCode: number, message?: string, executionTime?: number) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    socket?.close();
    if (message) write(`\r\n\x1b[31m${message}\x1b[0m`);
    write(`\r\n\x1b[38;5;244m[Process exited with code ${exitCode}]\x1b[0m\r\n`);
    onComplete({ exitCode, executionTime: executionTime ?? Math.round(performance.now() - start) });
  }

  function send(type: "input" | "eof" | "cancel", data?: string) {
    if (finished) return;
    const message = JSON.stringify({ type, data });
    if (socket.readyState === socket.CONNECTING) pending.push(message);
    else if (socket.readyState === socket.OPEN) socket.send(message);
  }

  try {
    socket = openSocket();
    socket.onopen = () => {
      if (finished) return;
      socket.send(JSON.stringify({ type: "init", ...request }));
      for (const message of pending) socket.send(message);
      pending.length = 0;
    };
    socket.onmessage = (event) => {
      if (finished) return;
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "output") write(msg.data);
        else if (msg.type === "status") write(`\x1b[38;5;244m${msg.data}\x1b[0m`);
        else if (msg.type === "stderr") write(`\x1b[31m${msg.data}\x1b[0m`);
        else if (msg.type === "error") finish(1, msg.data);
        else if (msg.type === "exit") finish(msg.code ?? 1, undefined, msg.executionTime);
      } catch {
        finish(1, "Invalid response from execution server.");
      }
    };
    socket.onerror = () => finish(1, "Could not connect to execution server.");
    socket.onclose = () => finish(1, "Connection closed before the program finished.");
  } catch {
    queueMicrotask(() => finish(1, "Could not open the terminal connection."));
  }

  return {
    input(data: string) {
      if (!endedInput) send("input", data);
    },
    endInput() {
      if (!endedInput) send("eof");
      endedInput = true;
    },
    stop() {
      if (finished) return;
      if (!socket || socket.readyState !== socket.OPEN) return finish(1, "Execution stopped.");
      send("cancel");
      clearTimeout(timer);
      timer = setTimeout(() => finish(1, "Execution stopped."), 3000);
    },
  };
}
