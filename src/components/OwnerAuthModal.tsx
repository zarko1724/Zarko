import React, { useState } from 'react';
import { Lock, X } from 'lucide-react';
import { loginOwnerWithEmail } from '../lib/firebase';

interface OwnerAuthModalProps {
  isOpen: boolean;
  onSuccess: () => void;
  onClose: () => void;
}

export const OwnerAuthModal: React.FC<OwnerAuthModalProps> = ({
  isOpen,
  onSuccess,
  onClose,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginOwnerWithEmail(email, password);
      setPassword('');
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0D0D0D]/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="owner-login-title"
    >
      <div className="w-full max-w-md rounded-3xl glossy-surface border border-[#CBCFCD]/20 p-6 sm:p-8 text-[#CBCFCD] shadow-2xl">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <h2
              id="owner-login-title"
              className="font-display text-sm sm:text-base font-bold uppercase tracking-wide text-[#CBCFCD]"
            >
              OWNER LOGIN
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close owner login"
            className="p-1.5 rounded-full bg-[#0D0D0D]/60 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[#CBCFCD] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label
              htmlFor="owner-email"
              className="block text-xs font-normal text-[#CBCFCD]/80 mb-1.5"
            >
              Email
            </label>
            <input
              id="owner-email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Owner email"
              autoComplete="email"
              autoFocus
              required
              className="w-full px-4 py-3 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors"
            />
          </div>

          <div>
            <label
              htmlFor="owner-password"
              className="block text-xs font-normal text-[#CBCFCD]/80 mb-1.5"
            >
              Password
            </label>
            <input
              id="owner-password"
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Password"
              autoComplete="current-password"
              required
              className="w-full px-4 py-3 rounded-2xl bg-[#0D0D0D]/60 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70 transition-colors"
            />
          </div>

          {error && <p className="text-xs text-[#F2644E]">{error}</p>}

          <div className="pt-2 flex flex-col items-center">
            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/15 text-sm font-medium text-[#CBCFCD] transition-all duration-200 disabled:opacity-50 min-h-[48px]"
            >
              <Lock className="w-4 h-4" />
              <span>{submitting ? 'Signing in...' : 'Login'}</span>
            </button>
            <span className="mt-2 h-[2px] w-20 rounded-full coral-glow-strip" aria-hidden="true" />
          </div>
        </form>
      </div>
    </div>
  );
};
