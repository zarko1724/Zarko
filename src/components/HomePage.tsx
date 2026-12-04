import React, { useState } from 'react';
import { ArrowRight, Plus, Users } from 'lucide-react';
import { formatFirebaseError } from '../lib/firebase';
import { extractRoomCode } from '../lib/roomService';

interface HomePageProps {
  onCreateRoom: (displayName: string) => Promise<void>;
  onJoinRoom: (roomId: string, displayName: string) => Promise<void>;
}

type ActiveFlow = 'idle' | 'create' | 'join';

export const HomePage: React.FC<HomePageProps> = ({ onCreateRoom, onJoinRoom }) => {
  const [flow, setFlow] = useState<ActiveFlow>('idle');
  const [displayName, setDisplayName] = useState('');
  const [roomInput, setRoomInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setError('Please enter your display name.');
      return;
    }
    try {
      setSubmitting(true);
      await onCreateRoom(trimmedName);
    } catch (err) {
      setError(formatFirebaseError(err, 'Unable to create a room right now. Please try again.'));
      setSubmitting(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedName = displayName.trim();
    const code = extractRoomCode(roomInput);
    if (!trimmedName) {
      setError('Please enter your display name.');
      return;
    }
    if (!code || code.length < 3) {
      setError('Enter a valid room code.');
      return;
    }
    try {
      setSubmitting(true);
      await onJoinRoom(code, trimmedName);
    } catch (err) {
      if (err instanceof Error && err.message === 'Room not found') {
        setError('Room not found. Check the room code and try again.');
      } else if (err instanceof Error && err.message === 'Room has ended') {
        setError('This room has ended.');
      } else if (err instanceof Error && err.message === 'Room is full') {
        setError('Room is full.');
      } else {
        setError(formatFirebaseError(err, 'Unable to join this room right now.'));
      }
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col justify-between px-5 py-6 sm:px-10 sm:py-8">
      {/* Minimal Top Bar */}
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-6">
        <span className="font-display text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#0D0D0D] whitespace-nowrap shrink-0">
          ZARKO STUDIO
        </span>
        <span className="font-hindi text-xs sm:text-sm font-normal text-[#0D0D0D]/70 whitespace-nowrap shrink-0">
          ज़ारको स्टूडियो
        </span>
      </header>

      {/* Main Centered Hero */}
      <main className="w-full max-w-3xl mx-auto flex flex-col items-center text-center py-10 sm:py-16">
        <h1 className="font-display text-4xl sm:text-6xl md:text-7xl font-extrabold uppercase text-[#0D0D0D] tracking-tight text-balance">
          ZARKO STUDIO
        </h1>

        <p className="mt-4 text-sm sm:text-base font-light tracking-wide text-[#0D0D0D]/80">
          Less noise. More balance.
        </p>

        <p className="mt-1.5 font-hindi text-xs sm:text-sm font-normal text-[#0D0D0D]/60">
          ज़ारको स्टूडियो
        </p>

        {/* Primary Action Buttons */}
        {flow === 'idle' && (
          <div className="mt-11 flex flex-col sm:flex-row items-center justify-center gap-5 w-full sm:w-auto">
            <div className="flex flex-col items-center w-full sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setFlow('create');
                }}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-8 py-4 rounded-full glossy-black-btn text-[#CBCFCD] text-sm font-medium tracking-wide transition-all duration-200 hover:-translate-y-0.5 min-h-[52px] whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4 text-[#CBCFCD]" />
                <span>Create Room</span>
              </button>
              <span className="mt-2 h-[2px] w-16 rounded-full coral-glow-strip" aria-hidden="true" />
            </div>

            <div className="flex flex-col items-center w-full sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setFlow('join');
                }}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-8 py-4 rounded-full bg-transparent hover:bg-[#0D0D0D]/5 border border-[#0D0D0D] text-[#0D0D0D] text-sm font-medium tracking-wide transition-all duration-200 hover:-translate-y-0.5 min-h-[52px] whitespace-nowrap shrink-0"
              >
                <Users className="w-4 h-4 text-[#0D0D0D]" />
                <span>Join Room</span>
              </button>
              <span className="mt-2 h-[2px] w-16 rounded-full coral-glow-strip opacity-85" aria-hidden="true" />
            </div>
          </div>
        )}

        {/* Create Room Glossy Dark Card */}
        {flow === 'create' && (
          <form
            onSubmit={handleCreateSubmit}
            className="mt-10 w-full max-w-md rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-6 sm:p-8 text-left text-[#CBCFCD]"
          >
            <div className="flex items-center justify-between mb-6">
              <h2 className="font-display text-sm sm:text-base font-bold uppercase tracking-wide text-[#CBCFCD]">
                CREATE ROOM
              </h2>
              <button
                type="button"
                onClick={() => {
                  setFlow('idle');
                  setError(null);
                }}
                className="text-xs font-light text-[#CBCFCD]/75 hover:text-[#CBCFCD] transition-colors px-3 py-1 rounded-full border border-[#CBCFCD]/25"
              >
                Back
              </button>
            </div>

            <label className="block text-xs font-normal text-[#CBCFCD]/80 mb-2">
              Your display name
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., Aarav"
              maxLength={32}
              autoFocus
              className="w-full px-4 py-3.5 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors"
            />

            {error && (
              <p className="mt-3 text-xs text-[#F2644E]">{error}</p>
            )}

            <div className="mt-6 flex flex-col items-center">
              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/15 text-sm font-medium text-[#CBCFCD] transition-all duration-200 disabled:opacity-50 min-h-[48px]"
              >
                <span>{submitting ? 'Creating room...' : 'Start Room'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <span className="mt-2 h-[2px] w-20 rounded-full coral-glow-strip" aria-hidden="true" />
            </div>
          </form>
        )}

        {/* Join Room Glossy Dark Card */}
        {flow === 'join' && (
          <form
            onSubmit={handleJoinSubmit}
            className="mt-10 w-full max-w-md rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-6 sm:p-8 text-left text-[#CBCFCD]"
          >
            <div className="flex items-center justify-between mb-6">
              <h2 className="font-display text-sm sm:text-base font-bold uppercase tracking-wide text-[#CBCFCD]">
                JOIN ROOM
              </h2>
              <button
                type="button"
                onClick={() => {
                  setFlow('idle');
                  setError(null);
                }}
                className="text-xs font-light text-[#CBCFCD]/75 hover:text-[#CBCFCD] transition-colors px-3 py-1 rounded-full border border-[#CBCFCD]/25"
              >
                Back
              </button>
            </div>

            <label className="block text-xs font-normal text-[#CBCFCD]/80 mb-2">
              Join with Room Code
            </label>
            <input
              type="text"
              value={roomInput}
              onChange={(e) => setRoomInput(e.target.value)}
              placeholder="Enter room code (e.g., abc123)"
              autoFocus
              className="w-full px-4 py-3.5 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors mb-4"
            />

            <label className="block text-xs font-normal text-[#CBCFCD]/80 mb-2">
              Your display name
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., Priya"
              maxLength={32}
              className="w-full px-4 py-3.5 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors"
            />

            {error && (
              <p className="mt-3 text-xs text-[#F2644E]">{error}</p>
            )}

            <div className="mt-6 flex flex-col items-center">
              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/15 text-sm font-medium text-[#CBCFCD] transition-all duration-200 disabled:opacity-50 min-h-[48px]"
              >
                <span>{submitting ? 'Checking room...' : 'Enter Room'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <span className="mt-2 h-[2px] w-20 rounded-full coral-glow-strip" aria-hidden="true" />
            </div>
          </form>
        )}
      </main>

      {/* Clean Matte Footer Metadata */}
      <footer className="w-full max-w-5xl mx-auto flex flex-col items-center gap-1.5 text-xs font-light text-[#0D0D0D]/65 py-2 text-center">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span>Real-Time Sync</span>
          <span aria-hidden="true">·</span>
          <span>Local Movie Playback</span>
          <span aria-hidden="true">·</span>
          <span>Live Chat</span>
        </div>
        <p className="text-[11px] text-[#0D0D0D]/55">
          Room activity and chat messages are saved.
        </p>
      </footer>
    </div>
  );
};
