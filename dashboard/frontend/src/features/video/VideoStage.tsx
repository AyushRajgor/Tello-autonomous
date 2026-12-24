import { Box, Map as MapIcon, ScanEye, Video, VideoOff, WifiOff } from "lucide-react";
import { useState } from "react";
import type { VideoStatus } from "@/types";
import drone from "@/assets/simulator.png";
import { FlightMap } from "@/features/map/FlightData";
import type { TrailPoint } from "@/lib/trail";

function HeadingScale({ heading }: { heading: number }) {
  const centre = Math.round(heading / 5) * 5;
  return (
    <div aria-hidden="true" className="compass-scale">
      {Array.from({ length: 31 }, (_, i) => {
        const angle = centre + (i - 15) * 5;
        const bearing = (angle + 720) % 360;
        return (
          <span key={angle} style={{ left: 50 + (angle - heading) * 0.65 + "%" }}>
            {bearing % 30 === 0 && <b>{String(bearing).padStart(3, "0")}</b>}
          </span>
        );
      })}
    </div>
  );
}

type Props = {
  frameSrc?: string;
  videoStatus: VideoStatus;
  cameraOn?: boolean;
  fps?: number | null;
  latencyMs?: number | null;
  linkLost?: boolean;
  simulated: boolean;
  position: TrailPoint;
  heading?: number;
  trail: TrailPoint[];
  onInspect?: () => void;
};

export function VideoStage({
  frameSrc,
  videoStatus,
  cameraOn = true,
  fps,
  latencyMs,
  linkLost,
  simulated,
  position,
  heading,
  trail,
  onInspect
}: Props) {
  const [map, setMap] = useState(false);
  const picture = cameraOn && videoStatus.active && frameSrc;
  const preview = simulated && !videoStatus.active && cameraOn;
  const source = videoStatus.source === "drone" ? "Drone camera" : "Webcam";
  const ViewIcon = preview ? Box : Video;
  return (
    <section aria-label="Camera" className="flight-stage" data-view={map ? "map" : preview ? "sim" : "camera"}>
      {map ? (
        <div className="map-view">
          <FlightMap x={position.x} y={position.y} heading={heading} trail={trail} />
          <span>Estimated path · Relative to takeoff</span>
        </div>
      ) : preview ? (
        <div className="airframe">
          <img src={drone} alt="Illustration of a Tello quadcopter" />
          <div className="blueprint" />
          {heading != null && <HeadingScale heading={heading} />}
          <div className="model-caption">
            <strong>DJI Tello</strong>Simulator · No camera
          </div>
        </div>
      ) : picture ? (
        <img src={frameSrc} alt="Live camera view from the drone" className="absolute inset-0 size-full object-contain" />
      ) : (
        <div className="absolute inset-0 grid place-content-center justify-items-center gap-2 px-6 text-center text-media-text">
          <VideoOff className="size-6" />
          <p className="text-sm font-medium">
            {!cameraOn ? "Camera feed is hidden" : videoStatus.active ? "Waiting for a fresh frame…" : "No video"}
          </p>
          <p className="max-w-[34ch] text-[13px] text-media-text-muted">
            {!cameraOn ? "Enable the feed in Display settings." : "Check the camera connection."}
          </p>
        </div>
      )}
      <div className="view-switch" role="group" aria-label="Flight view">
        <button aria-pressed={!map} onClick={() => setMap(false)}>
          <ViewIcon />
          {preview ? "Aircraft" : "Camera"}
        </button>
        <button aria-pressed={map} onClick={() => setMap(true)}>
          <MapIcon />
          Flight map
        </button>
      </div>
      <div className="stage-meta">
        {picture && !map && (
          <span>
            {source}
            {fps != null && " · " + fps + " fps"}
          </span>
        )}
        {latencyMs != null && <span>AI response {latencyMs} ms</span>}
        {picture && !map && onInspect && (
          <button onClick={onInspect} title="Send one frame to Gemini Decision 2 for a visual advisory">
            <ScanEye />
            Check frame
          </button>
        )}
      </div>
      {linkLost && (
        <div role="alert" className="absolute inset-0 grid place-items-center bg-media-scrim p-4">
          <div className="flex max-w-sm items-start gap-3 rounded-xl bg-card p-4 text-card-foreground shadow-overlay">
            <WifiOff className="size-5 shrink-0 text-destructive-text" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold">Link lost</p>
              <p className="mt-1 text-[13px]">Telemetry stopped. Keep clear of the drone and verify its position.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
