import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';

interface JoinGateProps {
  roomId: string;
  onJoin: (options: { displayName: string }) => Promise<void> | void;
  onBackHome: () => void;
}

export const JoinGate: React.FC<JoinGateProps> = ({ roomId, onJoin, onBackHome }) => {
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmed = displayName.trim();
    if (!trimmed) {
      setError('Please enter your name to join the room.');
      return;
    }
    try {
      setSubmitting(true);
      setError(null);
      await onJoin({ displayName: trimmed });
    } catch (err) {
      console.error('[Zarko Studio JoinGate Error]', err);
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Could not join room. Please try again.';
      setError(msg);
      setSubmitting(false);
    }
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
              placeholder="e.g., Komal"
              maxLength={32}
              autoFocus
              className="w-full px-4 py-3.5 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors"
            />
          </div>

          {error && (
            <p className="mt-3 text-xs text-[#F2644E]">{error}</p>
          )}

          <div className="mt-6 flex flex-col items-center">
            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/15 text-sm font-medium text-[#CBCFCD] transition-all duration-200 disabled:opacity-50 min-h-[48px]"
            >
              <span>{submitting ? 'Joining room...' : 'Join Room'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <span className="mt-2 h-[2px] w-20 rounded-full coral-glow-strip" aria-hidden="true" />
          </div>
          <p className="mt-4 text-center text-[11px] font-light text-[#CBCFCD]/60">
            Room activity and chat messages are saved.
          </p>
        </form>
      </main>

      <footer className="text-center font-hindi text-xs text-[#0D0D0D]/55">
        ज़ारको स्टूडियो
      </footer>
    </div>
  );
};
