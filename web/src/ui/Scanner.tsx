import { useEffect, useRef, useState } from "react";
import { readCardQr, type Card } from "../core/card";
import { messageOf, Problem } from "./parts";

const EVERY_MS = 120;
/** Wide enough to read the card, and small enough for a slow phone. */
const MAX_WIDTH = 800;

function cameraProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") {
    return "The camera is blocked. Allow it in your browser’s settings, or type the card in.";
  }
  if (name === "NotFoundError") return "This device has no camera. Type the card in instead.";
  return "The camera didn’t start. Type the card in instead.";
}

/** Reads a backup card with the camera. Pictures never leave the device. */
export function Scanner({
  onCard,
  onClose,
}: {
  onCard: (card: Card) => void;
  onClose: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const found = useRef(onCard);
  found.current = onCard;

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;

    async function start() {
      if (!navigator.mediaDevices) throw new DOMException("no camera", "NotFoundError");
      const [{ default: jsQR }, camera] = await Promise.all([
        import("jsqr"),
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: 1280 } },
        }),
      ]);
      stream = camera;
      if (stopped) return stop();
      const view = video.current!;
      view.srcObject = stream;
      await view.play();
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true })!;

      const look = () => {
        if (stopped) return;
        const scale = Math.min(1, MAX_WIDTH / view.videoWidth);
        canvas.width = Math.round(view.videoWidth * scale);
        canvas.height = Math.round(view.videoHeight * scale);
        context.drawImage(view, 0, 0, canvas.width, canvas.height);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(data, width, height, { inversionAttempts: "dontInvert" });
        if (code?.data) {
          try {
            const card = readCardQr(code.data);
            stop();
            return found.current(card);
          } catch (caught) {
            setError(messageOf(caught));
          }
        }
        timer = setTimeout(look, EVERY_MS);
      };
      look();
    }
    function stop() {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    }
    start().catch((caught) => {
      if (stopped) return;
      console.error(caught);
      setError(cameraProblem(caught));
    });
    return stop;
  }, []);

  return (
    <>
      <video ref={video} className="scanner" muted playsInline aria-label="Camera view" />
      {error ? (
        <Problem>{error}</Problem>
      ) : (
        <p role="status">Hold the card’s square code in view.</p>
      )}
      <button onClick={onClose}>Stop the camera</button>
    </>
  );
}
