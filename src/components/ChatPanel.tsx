import React, { useEffect, useRef, useState } from 'react';
import { Send, X } from 'lucide-react';
import type { ChatMessage } from '../../shared/types';

interface ChatPanelProps {
  isOpen: boolean;
  messages: ChatMessage[];
  socketId: string | null;
  onSendMessage: (text: string) => void;
  onClose: () => void;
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
  isOpen,
  messages,
  socketId,
  onSendMessage,
  onClose,
}) => {
  const [draft, setDraft] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, messages.length]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSendMessage(trimmed);
    setDraft('');
  };

  return (
    <>
      {/* Mobile backdrop */}
      <div
        onClick={onClose}
        className="md:hidden fixed inset-0 z-40 bg-[#0D0D0D]/55 backdrop-blur-[2px]"
        aria-hidden="true"
      />

      {/* Desktop Side Panel / Mobile Bottom Sheet */}
      <aside className="fixed md:relative inset-x-0 bottom-0 md:inset-auto z-50 md:z-20 h-[65dvh] md:h-full w-full md:w-80 lg:w-96 rounded-t-3xl md:rounded-3xl glossy-surface border border-[#0D0D0D]/40 flex flex-col shrink-0 text-[#CBCFCD] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#CBCFCD]/15">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot" aria-hidden="true" />
            <h2 className="font-display text-xs font-bold uppercase tracking-wider text-[#CBCFCD]">
              ROOM CHAT
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat"
            className="p-2 rounded-full bg-[#0D0D0D]/60 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[#CBCFCD] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
          {messages.length === 0 ? (
            <div className="h-full flex items-center justify-center text-center px-4">
              <p className="text-xs font-light leading-relaxed text-[#CBCFCD]/60">
                No messages yet. Say hello while you watch together.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const isMe = msg.senderId === socketId;
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                >
                  <div className="flex items-baseline gap-2 mb-1 px-1.5">
                    <span className="text-[11px] font-medium text-[#CBCFCD]/85">
                      {isMe ? 'You' : msg.senderName}
                    </span>
                    <span className="text-[10px] font-mono-tabular text-[#CBCFCD]/50">
                      {formatMessageTime(msg.timestamp)}
                    </span>
                  </div>
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm font-light leading-relaxed break-words border ${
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
          <div ref={listEndRef} />
        </div>

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="p-3.5 border-t border-[#CBCFCD]/15 flex items-center gap-2"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write a message..."
            maxLength={1000}
            className="flex-1 px-4 py-2.5 rounded-full bg-[#0D0D0D]/65 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/45 focus:outline-none focus:border-[#CBCFCD]/70 min-h-[44px]"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            aria-label="Send message"
            className="w-11 h-11 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors disabled:opacity-40 shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </aside>
    </>
  );
};
