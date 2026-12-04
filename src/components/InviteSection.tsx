import React, { useEffect, useState } from 'react';
import { Check, Copy, MessageCircle, Share2, X } from 'lucide-react';

interface InviteSectionProps {
  isOpen: boolean;
  roomId: string;
  onClose: () => void;
}

export const InviteSection: React.FC<InviteSectionProps> = ({
  isOpen,
  roomId,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    setCopied(false);
    setCopiedCode(false);
  }, [roomId]);

  if (!isOpen) return null;

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const inviteUrl = origin ? `${origin}/?room=${encodeURIComponent(roomId)}` : `/?room=${encodeURIComponent(roomId)}`;
  const shareText = `Join me on ZARKO Studio to watch together: ${inviteUrl}`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const copyText = async (value: string, onSuccess: () => void) => {
    try {
      await navigator.clipboard.writeText(value);
      onSuccess();
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        onSuccess();
      } catch {
        // ignore clipboard failure
      }
      document.body.removeChild(textarea);
    }
  };

  const handleCopyLink = () => {
    void copyText(inviteUrl, () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleCopyCode = () => {
    void copyText(roomId, () => {
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    });
  };

  const handleNativeShare = async () => {
    if (!canNativeShare) return;
    try {
      await navigator.share({
        title: 'Zarko Studio — Watch Party',
        text: 'Join me on ZARKO Studio to watch together:',
        url: inviteUrl,
      });
    } catch {
      // User cancelled native share sheet
    }
  };

  return (
    <section
      aria-label="Room Invite"
      className="absolute top-12 sm:top-14 inset-x-2.5 sm:left-auto sm:right-4 sm:w-[420px] z-40 rounded-3xl glossy-surface border border-[#CBCFCD]/20 p-4 sm:p-5 text-[#CBCFCD] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
          <h2 className="font-display text-xs font-bold uppercase tracking-wider text-[#CBCFCD]">
            INVITE PARTNER
          </h2>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close invite"
          className="p-1.5 rounded-full bg-[#0D0D0D]/60 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[#CBCFCD] transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Room Code row */}
      <div className="mt-3 flex items-center justify-between gap-2 rounded-2xl bg-[#0D0D0D]/55 border border-[#CBCFCD]/15 px-3.5 py-2">
        <div className="min-w-0">
          <span className="block text-[10px] uppercase tracking-wider text-[#CBCFCD]/55">
            Room Code
          </span>
          <span className="font-mono-tabular text-sm font-medium tracking-wider text-[#CBCFCD]">
            {roomId}
          </span>
        </div>
        <button
          type="button"
          onClick={handleCopyCode}
          className="px-3 py-1.5 rounded-full bg-[#2A2D2C] hover:bg-[#2A2D2C]/80 border border-[#CBCFCD]/20 text-[11px] font-medium text-[#CBCFCD] transition-colors shrink-0"
        >
          {copiedCode ? 'Copied!' : 'Copy Code'}
        </button>
      </div>

      {/* Shareable Invite Link */}
      <div className="mt-2.5 rounded-2xl bg-[#0D0D0D]/55 border border-[#CBCFCD]/15 px-3.5 py-2">
        <span className="block text-[10px] uppercase tracking-wider text-[#CBCFCD]/55">
          Invite Link
        </span>
        <p className="mt-0.5 text-xs font-mono-tabular text-[#CBCFCD]/90 truncate select-all">
          {inviteUrl}
        </p>
      </div>

      {/* Action Buttons */}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleCopyLink}
          className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[40px]"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-[#F2644E]" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          <span>{copied ? 'Copied!' : 'Copy Invite Link'}</span>
        </button>

        <a
          href={whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex-1 min-w-[140px] inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[40px]"
        >
          <MessageCircle className="w-3.5 h-3.5 text-[#F2644E]" />
          <span>Share on WhatsApp</span>
        </a>

        {canNativeShare && (
          <button
            type="button"
            onClick={handleNativeShare}
            aria-label="Share invite link"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[40px]"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span>Share</span>
          </button>
        )}
      </div>
    </section>
  );
};
