import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Send, X } from 'lucide-react';
import type { ChatMessage } from '../../shared/types';

interface ChatPanelProps {
  messages: ChatMessage[];
  selfId: string;
  onSendMessage: (text: string) => Promise<boolean> | void;
  chatError?: string | null;
  onClearChatError?: () => void;
  variant?: 'inline' | 'fullscreen-overlay';
  onClose?: () => void;
}

function formatMessageTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  messages,
  selfId,
  onSendMessage,
  chatError,
  onClearChatError,
  variant = 'inline',
  onClose,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = listContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [messages.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      const ok = await onSendMessage(trimmed);
      if (ok !== false) {
        setDraft('');
      }
    } finally {
      setSending(false);
    }
  };

  const isOverlay = variant === 'fullscreen-overlay';

  return (
    <aside
      className={
        isOverlay
          ? 'w-full sm:w-80 md:w-96 h-full min-h-0 rounded-2xl glossy-surface border border-[#CBCFCD]/20 flex flex-col text-[#CBCFCD] overflow-hidden shadow-2xl'
          : 'h-full min-h-0 w-full landscape:max-lg:w-72 sm:landscape:max-lg:w-80 lg:w-80 xl:w-96 rounded-2xl sm:rounded-3xl glossy-surface border border-[#0D0D0D]/40 flex flex-col shrink-0 text-[#CBCFCD] overflow-hidden'
      }
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-2 sm:py-3 border-b border-[#CBCFCD]/15 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <h2 className="font-display text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[#CBCFCD]">
              ROOM CHAT
            </h2>
          </div>
          <p className="mt-0.5 text-[10px] font-light text-[#CBCFCD]/55 truncate">
            Room activity and chat messages are saved.
          </p>
        </div>

        {isOverlay && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat"
            className="p-1.5 rounded-full bg-[#0D0D0D]/60 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[#CBCFCD] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Messages */}
      <div
        ref={listContainerRef}
        className="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-4 py-3 space-y-2.5 sm:space-y-3"
      >
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-center px-4">
            <p className="text-xs font-light leading-relaxed text-[#CBCFCD]/60">
              No messages yet. Say hello while you watch together.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMe = msg.senderId === selfId;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
              >
                <div className="flex items-baseline gap-2 mb-0.5 px-1.5">
                  <span className="text-[11px] font-medium text-[#CBCFCD]/85">
                    {isMe ? 'You' : msg.senderName}
                  </span>
                  <span className="text-[10px] font-mono-tabular text-[#CBCFCD]/50">
                    {formatMessageTime(msg.timestamp)}
                  </span>
                </div>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs sm:text-sm font-light leading-relaxed break-words border ${
                    isMe
                      ? 'bg-[#0D0D0D] border-[#CBCFCD]/15 text-[#CBCFCD]'
                      : 'bg-[#2A2D2C] border-[#CBCFCD]/20 text-[#CBCFCD]'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Visible Chat Save / Load Error */}
      {chatError && (
        <div
          role="alert"
          className="mx-2.5 sm:mx-3.5 mb-2 px-3 py-2 rounded-xl bg-[#0D0D0D]/85 border border-[#F2644E]/50 flex items-center justify-between gap-2 text-[11px] text-[#F2644E] shrink-0"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="break-words">{chatError}</span>
          </div>
          {onClearChatError && (
            <button
              type="button"
              onClick={onClearChatError}
              aria-label="Dismiss chat error"
              className="p-0.5 rounded hover:bg-[#CBCFCD]/10 shrink-0 text-[#CBCFCD]/70"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="p-2.5 sm:p-3.5 border-t border-[#CBCFCD]/15 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Write a message..."
          maxLength={1000}
          className="flex-1 px-4 py-2 rounded-full bg-[#0D0D0D]/65 border border-[#CBCFCD]/20 text-xs sm:text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/45 focus:outline-none focus:border-[#CBCFCD]/70 min-h-[40px] sm:min-h-[44px]"
        />
        <button
          type="submit"
          disabled={!draft.trim() || sending}
          aria-label="Send message"
          className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors disabled:opacity-40 shrink-0"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </aside>
  );
};
