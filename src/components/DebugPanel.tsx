import React, { useEffect, useMemo, useState } from 'react';
import { Bug, Check, Copy, RefreshCw, X } from 'lucide-react';
import type { WatchPartyDebugInfo } from '../../shared/types';

interface DebugPanelProps {
  debugInfo: WatchPartyDebugInfo;
  onRefreshStats: () => Promise<void> | void;
}

function buildPlainTextReport(info: WatchPartyDebugInfo): string {
  const lines: string[] = [];
  lines.push('=== ZARKO STUDIO WEBRTC DEBUG REPORT ===');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Room ID: ${info.roomId}`);
  lines.push(`Self Peer ID: ${info.selfPeerId}`);
  lines.push(
    `Firestore Participants: ${info.firestoreParticipantCount} total (${info.activeParticipantCount} active <=30s)`
  );
  info.firestoreParticipantsSummary.forEach((p, idx) => {
    lines.push(
      `  [${idx + 1}] ${p.name} (${p.id}) lastSeen=${
        p.lastSeenAgeSec === null ? 'n/a' : `${p.lastSeenAgeSec}s ago`
      }${p.stale ? ' [STALE >30s]' : ''}`
    );
  });

  lines.push('');
  lines.push('--- ICE & TURN CONFIG ---');
  lines.push(`STUN servers loaded: ${info.iceConfig.stunCount}`);
  lines.push(`TURN servers loaded: ${info.iceConfig.turnCount}`);
  lines.push(`TURN username present: ${info.iceConfig.hasTurnUsername ? 'yes' : 'no'}`);
  lines.push(`TURN credential present: ${info.iceConfig.hasTurnCredential ? 'yes' : 'no'}`);
  if (info.iceConfig.turnWarning) {
    lines.push(`TURN WARNING: ${info.iceConfig.turnWarning}`);
  }

  lines.push('');
  lines.push('--- VITE ENV VARIABLES (yes/no only) ---');
  info.iceConfig.viteEnvFlags.forEach((v) => {
    lines.push(`  ${v.name}: ${v.defined ? 'yes' : 'no'}`);
  });

  lines.push('');
  lines.push(`--- REMOTE PEER CONNECTIONS (${info.peers.length}) ---`);
  if (info.peers.length === 0) {
    lines.push('  (no active remote peer connections)');
  } else {
    info.peers.forEach((peer, idx) => {
      lines.push(`[Peer #${idx + 1}] ${peer.displayName} | id=${peer.peerId} (${peer.isOfferer ? 'offerer' : 'answerer'})`);
      lines.push(
        `  states: conn=${peer.connectionState} | ice=${peer.iceConnectionState} | gather=${peer.iceGatheringState} | sig=${peer.signalingState}`
      );
      lines.push(
        `  local tracks added: audio=${peer.localAudioTracks}, video=${peer.localVideoTracks}`
      );
      lines.push(
        `  remote audio tracks (${peer.remoteAudioTracks.length}): ${
          peer.remoteAudioTracks.length === 0
            ? 'none'
            : peer.remoteAudioTracks
                .map((t) => `[muted=${t.muted}, enabled=${t.enabled}, state=${t.readyState}]`)
                .join(' ')
        }`
      );
      lines.push(
        `  remote video tracks (${peer.remoteVideoTracks.length}): ${
          peer.remoteVideoTracks.length === 0
            ? 'none'
            : peer.remoteVideoTracks
                .map((t) => `[muted=${t.muted}, enabled=${t.enabled}, state=${t.readyState}]`)
                .join(' ')
        }`
      );
      lines.push(`  selected ICE candidate pair type: ${peer.selectedCandidatePairType}`);
    });
  }

  lines.push('');
  lines.push(`--- EVENT LOG (last ${info.logs.length}, max 40) ---`);
  info.logs.forEach((entry) => {
    lines.push(`[${entry.timestamp}] [${entry.category}] ${entry.message}`);
  });

  return lines.join('\n');
}

export const DebugPanel: React.FC<DebugPanelProps> = ({ debugInfo, onRefreshStats }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    onRefreshStats();
    const timer = setInterval(() => {
      onRefreshStats();
    }, 1500);
    return () => clearInterval(timer);
  }, [isOpen, onRefreshStats]);

  const plainTextReport = useMemo(() => buildPlainTextReport(debugInfo), [debugInfo]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(plainTextReport);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = plainTextReport;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // ignore copy error
      }
      document.body.removeChild(textarea);
    }
  };

  return (
    <>
      {/* Small floating Debug trigger in the top-left corner of the room page */}
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        aria-expanded={isOpen}
        aria-label="Toggle WebRTC Debug Panel"
        className="fixed top-14 left-3 sm:top-16 sm:left-4 z-[9998] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[#2A2D2C]/90 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 text-[11px] font-mono-tabular text-[#CBCFCD] shadow-lg transition-colors"
      >
        <Bug className="w-3 h-3 text-[#F2644E]" />
        <span>Debug</span>
      </button>

      {/* Semi-transparent dark scrollable monospace overlay */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="WebRTC Debug Panel"
          className="fixed inset-0 z-[10000] bg-[#0D0D0D]/80 backdrop-blur-sm p-3 sm:p-5 flex flex-col"
        >
          <div className="w-full max-w-4xl mx-auto flex-1 min-h-0 rounded-2xl bg-[#0D0D0D]/95 border border-[#CBCFCD]/25 text-[#CBCFCD] flex flex-col overflow-hidden shadow-2xl">
            {/* Header Bar */}
            <div className="px-3.5 py-2.5 border-b border-[#CBCFCD]/20 bg-[#2A2D2C]/80 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Bug className="w-4 h-4 text-[#F2644E] shrink-0" />
                <span className="font-mono-tabular text-xs font-semibold uppercase tracking-wider truncate">
                  Zarko WebRTC Debug
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onRefreshStats()}
                  aria-label="Refresh stats"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/70 border border-[#CBCFCD]/25 text-[11px] font-mono-tabular text-[#CBCFCD]"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Stats</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/70 border border-[#CBCFCD]/25 text-[11px] font-mono-tabular text-[#CBCFCD]"
                >
                  {copied ? (
                    <Check className="w-3 h-3 text-[#F2644E]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  aria-label="Close debug panel"
                  className="p-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/70 border border-[#CBCFCD]/25 text-[#CBCFCD]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-4 space-y-4 font-mono-tabular text-[11px] leading-relaxed">
              {/* TURN Missing Warning */}
              {debugInfo.iceConfig.turnWarning && (
                <div className="rounded-xl border border-[#F2644E] bg-[#F2644E]/15 px-3 py-2.5 text-[#CBCFCD]">
                  <span className="font-bold text-[#F2644E]">TURN WARNING: </span>
                  <span>{debugInfo.iceConfig.turnWarning}</span>
                </div>
              )}

              {/* Room & Self Summary */}
              <section className="rounded-xl bg-[#2A2D2C]/50 border border-[#CBCFCD]/15 p-3 space-y-1.5">
                <div className="text-[#CBCFCD]/65 uppercase tracking-wider text-[10px]">
                  Room &amp; Firestore Presence
                </div>
                <div>Room ID: {debugInfo.roomId}</div>
                <div className="break-all">Self Peer ID: {debugInfo.selfPeerId}</div>
                <div>
                  Firestore Participant Docs: {debugInfo.firestoreParticipantCount} (Active &le;30s:{' '}
                  {debugInfo.activeParticipantCount})
                </div>
                <div className="pt-1 space-y-0.5 text-[#CBCFCD]/85">
                  {debugInfo.firestoreParticipantsSummary.map((p) => (
                    <div key={p.id} className="break-all">
                      • {p.name} | id={p.id} | lastSeen=
                      {p.lastSeenAgeSec === null ? 'n/a' : `${p.lastSeenAgeSec}s ago`}
                      {p.stale ? ' [STALE >30s IGNORED]' : ''}
                      {p.id === debugInfo.selfPeerId ? ' [YOU]' : ''}
                    </div>
                  ))}
                </div>
              </section>

              {/* ICE & TURN Summary */}
              <section className="rounded-xl bg-[#2A2D2C]/50 border border-[#CBCFCD]/15 p-3 space-y-1.5">
                <div className="text-[#CBCFCD]/65 uppercase tracking-wider text-[10px]">
                  ICE Server Configuration
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>STUN loaded: {debugInfo.iceConfig.stunCount}</div>
                  <div>TURN loaded: {debugInfo.iceConfig.turnCount}</div>
                  <div>
                    TURN user: {debugInfo.iceConfig.hasTurnUsername ? 'yes' : 'no'}
                  </div>
                  <div>
                    TURN cred: {debugInfo.iceConfig.hasTurnCredential ? 'yes' : 'no'}
                  </div>
                </div>
                <div className="pt-2 border-t border-[#CBCFCD]/10">
                  <div className="text-[#CBCFCD]/65 uppercase tracking-wider text-[10px] mb-1">
                    VITE_ Environment Variables (yes / no only)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5">
                    {debugInfo.iceConfig.viteEnvFlags.map((v) => (
                      <div key={v.name} className="flex justify-between gap-2">
                        <span className="truncate text-[#CBCFCD]/80">{v.name}</span>
                        <span className={v.defined ? 'text-[#CBCFCD]' : 'text-[#F2644E]'}>
                          {v.defined ? 'yes' : 'no'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              {/* Per-Peer Connection Blocks */}
              <section className="space-y-2">
                <div className="text-[#CBCFCD]/65 uppercase tracking-wider text-[10px]">
                  Remote Peer Connections ({debugInfo.peers.length})
                </div>
                {debugInfo.peers.length === 0 ? (
                  <div className="rounded-xl bg-[#2A2D2C]/40 border border-[#CBCFCD]/15 p-3 text-[#CBCFCD]/65">
                    No remote peer connections yet.
                  </div>
                ) : (
                  debugInfo.peers.map((peer) => (
                    <div
                      key={peer.peerId}
                      className="rounded-xl bg-[#2A2D2C]/50 border border-[#CBCFCD]/20 p-3 space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#CBCFCD]">
                          {peer.displayName} ({peer.isOfferer ? 'offerer' : 'answerer'})
                        </span>
                        <span className="text-[#F2644E]">
                          ICE Pair: {peer.selectedCandidatePairType}
                        </span>
                      </div>
                      <div className="break-all text-[#CBCFCD]/80">peerId: {peer.peerId}</div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-1">
                        <div>conn: {peer.connectionState}</div>
                        <div>ice: {peer.iceConnectionState}</div>
                        <div>gather: {peer.iceGatheringState}</div>
                        <div>sig: {peer.signalingState}</div>
                      </div>
                      <div className="pt-1">
                        local tracks added: audio={peer.localAudioTracks} | video=
                        {peer.localVideoTracks}
                      </div>
                      <div>
                        remote audio ({peer.remoteAudioTracks.length}):{' '}
                        {peer.remoteAudioTracks.length === 0
                          ? 'none'
                          : peer.remoteAudioTracks
                              .map(
                                (t, i) =>
                                  `#${i + 1}[muted=${t.muted}, enabled=${t.enabled}, ${t.readyState}]`
                              )
                              .join(' ')}
                      </div>
                      <div>
                        remote video ({peer.remoteVideoTracks.length}):{' '}
                        {peer.remoteVideoTracks.length === 0
                          ? 'none'
                          : peer.remoteVideoTracks
                              .map(
                                (t, i) =>
                                  `#${i + 1}[muted=${t.muted}, enabled=${t.enabled}, ${t.readyState}]`
                              )
                              .join(' ')}
                      </div>
                    </div>
                  ))
                )}
              </section>

              {/* Rolling 40-Event Log */}
              <section className="rounded-xl bg-[#2A2D2C]/40 border border-[#CBCFCD]/15 p-3 space-y-1">
                <div className="text-[#CBCFCD]/65 uppercase tracking-wider text-[10px]">
                  Event Log (Last {debugInfo.logs.length} / 40)
                </div>
                {debugInfo.logs.length === 0 ? (
                  <div className="text-[#CBCFCD]/60">No events logged yet.</div>
                ) : (
                  <div className="space-y-0.5">
                    {debugInfo.logs.map((log) => (
                      <div key={log.id} className="break-words">
                        <span className="text-[#CBCFCD]/55">[{log.timestamp}]</span>{' '}
                        <span
                          className={
                            log.category.includes('ERROR') ||
                            log.category.includes('PERMISSION') ||
                            log.category.includes('WARNING')
                              ? 'text-[#F2644E]'
                              : 'text-[#CBCFCD]/90'
                          }
                        >
                          [{log.category}]
                        </span>{' '}
                        <span>{log.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
