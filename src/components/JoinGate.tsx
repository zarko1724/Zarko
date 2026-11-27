import React, { useState } from 'react';
import { ArrowRight, Mic, Video } from 'lucide-react';

interface JoinGateProps {
  roomId: string;
  onJoin: (options: { displayName: string; micOn: boolean; camOn: boolean }) => void;
  onBackHome: () => void;
}

export const JoinGate: React.FC<JoinGateProps> = ({ roomId, onJoin, onBackHome }) => {
  const [displayName, setDisplayName] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setError('Please enter your name to join the room.');
      return;
    }
    onJoin({ displayName: trimmed, micOn, camOn });
  };

  return (
    <div className="min-h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col justify-between px-5 py-6 sm:px-10 sm:py-8">
      <header className="w-full max-w-4xl mx-auto flex items-center justify-between">
        <button
          type="button"
          onClick={onBackHome}
          className="font-display text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#0D0D0D] hover:opacity-75 transition-opacity"
        >
          ZARKO STUDIO
        </button>
        <div className="flex items-center gap-2 text-xs font-mono-tabular text-[#0D0D0D]/80">
          <span className="w-1.5 h-1.5 rounded-full coral-glow-dot" aria-hidden="true" />
          <span>Room · {roomId}</span>
        </div>
      </header>

      <main className="w-full max-w-md mx-auto my-auto py-8">
        <div className="text-center mb-7">
          <h1 className="font-display text-2xl sm:text-4xl font-extrabold uppercase text-[#0D0D0D] tracking-tight">
            JOIN ROOM
          </h1>
          <p className="mt-2.5 text-sm font-light text-[#0D0D0D]/75">
            Enter your name to step into room <span className="font-mono-tabular font-medium text-[#0D0D0D]">{roomId}</span>.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-6 sm:p-8 text-[#CBCFCD]"
        >
          <div>
            <label className="block text-xs font-normal text-[#CBCFCD]/80 mb-2">
              Display name
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Your name"
              maxLength={32}
              autoFocus
              className="w-full px-4 py-3.5 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors"
            />
          </div>

          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMicOn((v) => !v)}
              className="flex-1 inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-full bg-[#0D0D0D]/75 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-all duration-150 min-h-[44px]"
            >
              <span className="relative inline-flex items-center justify-center">
                <Mic className="w-4 h-4 text-[#CBCFCD]" />
                {!micOn && (
                  <span
                    aria-hidden="true"
                    className="absolute w-5 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full shadow-[0_0_6px_rgba(242,100,78,0.85)]"
                  />
                )}
              </span>
              <span>{micOn ? 'Mic On' : 'Mic Off'}</span>
            </button>

            <button
              type="button"
              onClick={() => setCamOn((v) => !v)}
              className="flex-1 inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-full bg-[#0D0D0D]/75 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-all duration-150 min-h-[44px]"
            >
              <span className="relative inline-flex items-center justify-center">
                <Video className="w-4 h-4 text-[#CBCFCD]" />
                {!camOn && (
                  <span
                    aria-hidden="true"
                    className="absolute w-5 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full shadow-[0_0_6px_rgba(242,100,78,0.85)]"
                  />
                )}
              </span>
              <span>{camOn ? 'Camera On' : 'Camera Off'}</span>
            </button>
          </div>

          {error && (
            <p className="mt-3 text-xs text-[#F2644E]">{error}</p>
          )}

          <div className="mt-6 flex flex-col items-center">
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/15 text-sm font-medium text-[#CBCFCD] transition-all duration-200 min-h-[48px]"
            >
              <span>Join Room</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <span className="mt-2 h-[2px] w-20 rounded-full coral-glow-strip" aria-hidden="true" />
          </div>
        </form>
      </main>

      <footer className="text-center font-hindi text-xs text-[#0D0D0D]/55">
        ज़ारको स्टूडियो
      </footer>
    </div>
  );
};
