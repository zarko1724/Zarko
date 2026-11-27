import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, GripHorizontal, Mic, Minimize2, Maximize2, Video } from 'lucide-react';
import type { Participant } from '../../shared/types';

interface FloatingCamerasProps {
  participants: Participant[];
  socketId: string | null;
  localCamStream: MediaStream | null;
  remoteCamStreams: Record<string, MediaStream>;
}

interface CameraTileProps {
  participant: Participant;
  isMe: boolean;
  stream: MediaStream | null;
}

const CameraTile: React.FC<CameraTileProps> = ({ participant, isMe, stream }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasVideo = participant.camOn && Boolean(stream?.getVideoTracks().some((t) => t.readyState === 'live'));

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream && hasVideo) {
      el.srcObject = stream;
      el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [stream, hasVideo]);

  const initial = participant.name.trim().charAt(0).toUpperCase() || '?';

  return (
    <div className="relative w-32 sm:w-40 aspect-video rounded-2xl overflow-hidden bg-[#0D0D0D] border border-[#CBCFCD]/15 shadow-lg shrink-0">
      {hasVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover ${isMe ? '-scale-x-100' : ''}`}
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-[#2A2D2C]/70">
          <div className="w-8 h-8 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 flex items-center justify-center text-xs font-medium text-[#CBCFCD]">
            {initial}
          </div>
          <span className="relative inline-flex items-center justify-center">
            <Video className="w-3 h-3 text-[#CBCFCD]/55" />
            <span
              aria-hidden="true"
              className="absolute w-3.5 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full"
            />
          </span>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 px-2.5 py-1 bg-[#0D0D0D]/80 flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-light text-[#CBCFCD] truncate">
          {participant.name}
          {isMe ? ' (You)' : ''}
        </span>
        {!participant.micOn && (
          <span className="relative inline-flex items-center justify-center shrink-0" aria-label="Mic off">
            <Mic className="w-3 h-3 text-[#CBCFCD]/75" />
            <span
              aria-hidden="true"
              className="absolute w-3.5 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full"
            />
          </span>
        )}
      </div>
    </div>
  );
};

export const FloatingCameras: React.FC<FloatingCamerasProps> = ({
  participants,
  socketId,
  localCamStream,
  remoteCamStreams,
}) => {
  const [hidden, setHidden] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ dragging: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.dragging) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    const clampedX = Math.max(-window.innerWidth + 180, Math.min(24, dragStateRef.current.origX + dx));
    const clampedY = Math.max(-24, Math.min(window.innerHeight - 200, dragStateRef.current.origY + dy));
    setOffset({ x: clampedX, y: clampedY });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.dragging) return;
    dragStateRef.current.dragging = false;
    try {
      (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  if (participants.length === 0) return null;

  if (hidden) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        className="absolute top-3 right-3 z-30 inline-flex items-center gap-2 px-4 py-2 rounded-full glossy-surface border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-transform hover:scale-[1.02]"
      >
        <span className="w-1.5 h-1.5 rounded-full coral-glow-dot" aria-hidden="true" />
        <Eye className="w-3.5 h-3.5" />
        <span>Show Cameras ({participants.length})</span>
      </button>
    );
  }

  return (
    <div
      style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
      className="absolute top-3 right-3 z-30 max-w-[calc(100vw-28px)] rounded-2xl glossy-surface border border-[#CBCFCD]/20 overflow-hidden"
    >
      {/* Drag Handle & Minimize/Hide Controls */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="flex items-center justify-between gap-4 px-3.5 py-2 border-b border-[#CBCFCD]/15 cursor-grab active:cursor-grabbing touch-none"
      >
        <div className="flex items-center gap-2 text-[11px] text-[#CBCFCD]/85">
          <GripHorizontal className="w-3.5 h-3.5 text-[#CBCFCD]/60" />
          <span className="w-1.5 h-1.5 rounded-full coral-glow-dot" aria-hidden="true" />
          <span className="font-medium tracking-wide">Call · {participants.length}</span>
        </div>
        <div
          className="flex items-center gap-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? 'Expand camera tiles' : 'Minimize camera tiles'}
            className="p-1 rounded-full hover:bg-[#CBCFCD]/15 text-[#CBCFCD]/80 hover:text-[#CBCFCD] transition-colors"
          >
            {minimized ? (
              <Maximize2 className="w-3.5 h-3.5" />
            ) : (
              <Minimize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setHidden(true)}
            aria-label="Hide camera tiles"
            className="p-1 rounded-full hover:bg-[#CBCFCD]/15 text-[#CBCFCD]/80 hover:text-[#CBCFCD] transition-colors"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Camera Tiles Grid */}
      {!minimized && (
        <div className="p-2.5 flex flex-wrap gap-2 max-w-[356px] max-h-[260px] overflow-y-auto">
          {participants.map((p) => {
            const isMe = p.id === socketId;
            const stream = isMe ? localCamStream : remoteCamStreams[p.id] || null;
            return (
              <CameraTile
                key={p.id}
                participant={p}
                isMe={isMe}
                stream={stream}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
