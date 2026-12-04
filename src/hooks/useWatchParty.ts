import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  ChatMessage,
  DebugLogEntry,
  DebugRemoteTrackState,
  IceConfigSummary,
  MediaSource,
  Participant,
  PeerDebugInfo,
  PlaybackState,
  PlaybackUpdatePayload,
  QualityPreset,
  RoomState,
  WatchPartyDebugInfo,
} from '../../shared/types';
import { db, firebaseConfig, formatFirebaseError } from '../lib/firebase';
import {
  applyCinemaSenderQuality,
  getDisplayMediaConstraints,
  ICE_SERVERS,
  resolveIceServers,
  summarizeIceServers,
} from '../lib/webrtcConfig';

interface SignalingSDP {
  type: 'offer' | 'answer';
  sdp: string;
  fromId: string;
  seq: number;
}

interface PeerEntry {
  peerId: string;
  displayName: string;
  pc: RTCPeerConnection;
  callId: string;
  isOfferer: boolean;
  suppressNegotiation: boolean;
  initialOfferCreated: boolean;
  hasCompletedInitialHandshake: boolean;
  makingOffer: boolean;
  localSeq: number;
  lastHandledOfferSeq: number;
  lastHandledOfferSdp: string | null;
  lastHandledAnswerSeq: number;
  lastHandledAnswerSdp: string | null;
  pendingCandidates: RTCIceCandidateInit[];
  camAudioSender: RTCRtpSender | null;
  camVideoSender: RTCRtpSender | null;
  cinemaAudioSender: RTCRtpSender | null;
  cinemaVideoSender: RTCRtpSender | null;
  camSenders: RTCRtpSender[];
  cinemaSenders: RTCRtpSender[];
  remoteCamStream: MediaStream;
  remoteCinemaStream: MediaStream;
  unsubscribers: Unsubscribe[];
  signalQueue: Promise<void>;
  selectedCandidatePairType: string;
}

interface UseWatchPartyOptions {
  roomId: string;
  displayName: string;
  participantId: string;
  initialMicOn?: boolean;
  initialCamOn?: boolean;
  isChatOpen: boolean;
}

const HEARTBEAT_INTERVAL_MS = 10_000;
const STALE_PARTICIPANT_MS = 30_000;
const MAX_DEBUG_LOGS = 40;

function formatLogTime(date = new Date()): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(
    date.getMilliseconds()
  )}`;
}

function parseLastSeenMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (raw instanceof Timestamp) {
    return raw.toMillis();
  }
  if (raw && typeof raw === 'object' && 'toMillis' in raw && typeof (raw as { toMillis: unknown }).toMillis === 'function') {
    return (raw as { toMillis: () => number }).toMillis();
  }
  return null;
}

function formatMediaPermissionError(err: unknown, deviceLabel: string): string {
  console.error(`[Zarko Studio ${deviceLabel} Error]`, err);
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name || '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return `${deviceLabel} permission denied. Please allow access in your browser settings.`;
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return `No ${deviceLabel.toLowerCase()} device was found on this system.`;
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return `${deviceLabel} is already in use by another application.`;
    }
  }
  return `Unable to access ${deviceLabel.toLowerCase()}.`;
}

function isFirestorePermissionError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      String((err as { code?: unknown }).code || '') === 'permission-denied'
  );
}

function buildParticipantRestDeleteUrl(roomId: string, participantId: string): string {
  const projectId = encodeURIComponent(firebaseConfig.projectId);
  const apiKey = encodeURIComponent(firebaseConfig.apiKey);
  const rId = encodeURIComponent(roomId);
  const pId = encodeURIComponent(participantId);
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/rooms/${rId}/participants/${pId}?key=${apiKey}`;
}

function replaceStreamTrackOfKind(stream: MediaStream, newTrack: MediaStreamTrack) {
  for (const existing of stream.getTracks()) {
    if (existing.kind === newTrack.kind && existing.id !== newTrack.id) {
      stream.removeTrack(existing);
    }
  }
  if (!stream.getTracks().some((t) => t.id === newTrack.id)) {
    stream.addTrack(newTrack);
  }
}

export function useWatchParty({
  roomId,
  displayName,
  participantId,
  initialMicOn = true,
  initialCamOn = false,
  isChatOpen,
}: UseWatchPartyOptions) {
  const [joinError, setJoinError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  const [micOn, setMicOn] = useState(initialMicOn);
  const [camOn, setCamOn] = useState(initialCamOn);
  const [quality, setQualityState] = useState<QualityPreset>('auto');
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  const [localCamStream, setLocalCamStream] = useState<MediaStream | null>(null);
  const [localCinemaStream, setLocalCinemaStream] = useState<MediaStream | null>(null);
  const [remoteCamStreams, setRemoteCamStreams] = useState<Record<string, MediaStream>>({});
  const [remoteCinemaStream, setRemoteCinemaStream] = useState<MediaStream | null>(null);
  const [streamRevision, setStreamRevision] = useState(0);

  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const localCamStreamRef = useRef<MediaStream | null>(null);
  const localCinemaStreamRef = useRef<MediaStream | null>(null);
  const roomStateRef = useRef<RoomState | null>(null);
  const qualityRef = useRef<QualityPreset>('auto');
  const isChatOpenRef = useRef(isChatOpen);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const initialMessagesLoadedRef = useRef(false);
  const cleanedUpRef = useRef(false);

  const iceServersRef = useRef<RTCIceServer[]>(ICE_SERVERS);
  const iceConfigSummaryRef = useRef<IceConfigSummary>(summarizeIceServers(ICE_SERVERS));
  const rawParticipantsRef = useRef<Participant[]>([]);
  const serverClockOffsetMsRef = useRef<number>(0);
  const lastRemoteCamIdsRef = useRef<string>('');
  const lastRemoteCinemaKeyRef = useRef<string>('');
  const debugLogsRef = useRef<DebugLogEntry[]>([]);
  const debugLogCounterRef = useRef(0);
  const [debugRevision, setDebugRevision] = useState(0);

  const autoBitrateRef = useRef<{ maxBitrateBps: number; scaleDownBy: number }>({
    maxBitrateBps: 6_000_000,
    scaleDownBy: 1,
  });
  const prevPacketsLostRef = useRef<Map<string, { lost: number; sent: number }>>(new Map());

  isChatOpenRef.current = isChatOpen;
  qualityRef.current = quality;

  const pushDebugLog = useCallback((category: string, message: string) => {
    const entry: DebugLogEntry = {
      id: ++debugLogCounterRef.current,
      timestamp: formatLogTime(),
      category,
      message,
    };
    const next = [...debugLogsRef.current, entry];
    debugLogsRef.current = next.length > MAX_DEBUG_LOGS ? next.slice(-MAX_DEBUG_LOGS) : next;
    setDebugRevision((r) => r + 1);
  }, []);

  const bumpDebugRevision = useCallback(() => {
    setDebugRevision((r) => r + 1);
  }, []);

  useEffect(() => {
    if (isChatOpen) {
      setUnreadCount(0);
    }
  }, [isChatOpen]);

  const updateLocalCamStream = useCallback((stream: MediaStream | null) => {
    localCamStreamRef.current = stream;
    setLocalCamStream(stream);
    setStreamRevision((r) => r + 1);
    setDebugRevision((r) => r + 1);
  }, []);

  const updateLocalCinemaStream = useCallback((stream: MediaStream | null) => {
    localCinemaStreamRef.current = stream;
    setLocalCinemaStream(stream);
    setStreamRevision((r) => r + 1);
    setDebugRevision((r) => r + 1);
  }, []);

  const updateMyParticipantDoc = useCallback(
    async (
      updates: Partial<
        Pick<
          Participant,
          'micOn' | 'camOn' | 'isPresenting' | 'camStreamId' | 'cinemaStreamId' | 'isHost'
        >
      >
    ) => {
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), {
          ...updates,
          lastSeen: serverTimestamp(),
        });
      } catch (err) {
        console.error('[Zarko Studio Participant Update Error]', err);
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `updateMyParticipantDoc failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [roomId, participantId, pushDebugLog]
  );

  // Separate remote camera/voice streams from remote screen-share/movie stream cleanly without churn
  const reclassifyRemoteStreams = useCallback(
    (latestRoomState: RoomState | null, forceRevisionBump = false) => {
      if (!latestRoomState) return;
      const nextCamStreams: Record<string, MediaStream> = {};
      let nextCinema: MediaStream | null = null;
      const presenterId = latestRoomState.mediaSource.presenterId;
      const isPresentingMedia =
        latestRoomState.mediaSource.type === 'webrtc-screen' ||
        latestRoomState.mediaSource.type === 'webrtc-file';

      const camKeyParts: string[] = [];
      let cinemaKey = 'none';

      for (const participant of latestRoomState.participants) {
        if (participant.id === participantId) continue;
        const peer = peersRef.current.get(participant.id);
        if (!peer) continue;

        if (peer.remoteCamStream.getTracks().length > 0) {
          nextCamStreams[participant.id] = peer.remoteCamStream;
          const trackSig = peer.remoteCamStream
            .getTracks()
            .map((t) => `${t.id}:${t.readyState}`)
            .join(',');
          camKeyParts.push(`${participant.id}=${peer.remoteCamStream.id}[${trackSig}]`);
        }

        const isThisPresenter =
          (isPresentingMedia && participant.id === presenterId) ||
          Boolean(participant.isPresenting && participant.cinemaStreamId);

        if (isThisPresenter && peer.remoteCinemaStream.getTracks().length > 0) {
          nextCinema = peer.remoteCinemaStream;
          const cTrackSig = peer.remoteCinemaStream
            .getTracks()
            .map((t) => `${t.id}:${t.readyState}`)
            .join(',');
          cinemaKey = `${participant.id}=${peer.remoteCinemaStream.id}[${cTrackSig}]`;
        }
      }

      const camKey = camKeyParts.join('|');
      const camChanged = camKey !== lastRemoteCamIdsRef.current;
      const cinemaChanged = cinemaKey !== lastRemoteCinemaKeyRef.current;

      if (camChanged) {
        lastRemoteCamIdsRef.current = camKey;
        setRemoteCamStreams(nextCamStreams);
      }
      if (cinemaChanged) {
        lastRemoteCinemaKeyRef.current = cinemaKey;
        setRemoteCinemaStream(nextCinema);
      }
      if (camChanged || cinemaChanged || forceRevisionBump) {
        setStreamRevision((r) => r + 1);
        setDebugRevision((r) => r + 1);
      }
    },
    [participantId]
  );

  useEffect(() => {
    if (roomState) {
      reclassifyRemoteStreams(roomState);
    }
  }, [roomState, reclassifyRemoteStreams]);

  // Attach/replace local tracks into pre-allocated sendrecv senders (NEVER triggers renegotiation!)
  const syncLocalTracksToPeer = useCallback(
    async (entry: PeerEntry) => {
      if (entry.pc.signalingState === 'closed') return;
      const camStream = localCamStreamRef.current;
      const cinemaStream = localCinemaStreamRef.current;

      const targetCamAudio = camStream?.getAudioTracks()[0] ?? null;
      const targetCamVideo = camStream?.getVideoTracks()[0] ?? null;
      const targetCinemaAudio = cinemaStream?.getAudioTracks()[0] ?? null;
      const targetCinemaVideo = cinemaStream?.getVideoTracks()[0] ?? null;

      const pairs: Array<{
        label: string;
        sender: RTCRtpSender | null;
        track: MediaStreamTrack | null;
      }> = [
        { label: 'cam-audio', sender: entry.camAudioSender, track: targetCamAudio },
        { label: 'cam-video', sender: entry.camVideoSender, track: targetCamVideo },
        { label: 'cinema-audio', sender: entry.cinemaAudioSender, track: targetCinemaAudio },
        { label: 'cinema-video', sender: entry.cinemaVideoSender, track: targetCinemaVideo },
      ];

      let updated = false;
      for (const { label, sender, track } of pairs) {
        if (!sender) continue;
        if (sender.track !== track) {
          try {
            await sender.replaceTrack(track);
            updated = true;
            console.log(
              `[WebRTC Track] replaceTrack(${label}) -> ${track ? `${track.kind}:${track.id}` : 'null'}`
            );
          } catch (err) {
            pushDebugLog(
              'ERROR',
              `replaceTrack(${label}) failed: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }

      if (updated) {
        bumpDebugRevision();
      }
    },
    [bumpDebugRevision, pushDebugLog]
  );

  const syncAllPeersTracks = useCallback(() => {
    for (const entry of peersRef.current.values()) {
      void syncLocalTracksToPeer(entry);
    }
  }, [syncLocalTracksToPeer]);

  const applyPendingQualityToCinemaSenders = useCallback((entry: PeerEntry) => {
    if (entry.pc.signalingState !== 'stable') return;
    for (const sender of entry.cinemaSenders) {
      if (sender.track?.kind === 'video') {
        applyCinemaSenderQuality(
          sender,
          qualityRef.current,
          qualityRef.current === 'auto' ? autoBitrateRef.current : undefined
        );
      }
    }
  }, []);

  // Only the smaller participantId creates the single initial offer after all local tracks are added
  const sendOfferToFirestore = useCallback(
    async (entry: PeerEntry) => {
      if (!entry.isOfferer || entry.pc.signalingState === 'closed') return;
      if (entry.makingOffer || entry.pc.signalingState !== 'stable') {
        return;
      }

      const callDocRef = doc(db, 'rooms', roomId, 'calls', entry.callId);

      try {
        entry.makingOffer = true;

        const offerDesc = await entry.pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        if (entry.pc.signalingState !== 'stable') {
          return;
        }
        await entry.pc.setLocalDescription(offerDesc);
        if (!entry.pc.localDescription) return;

        const nextSeq = entry.localSeq + 1;
        entry.localSeq = nextSeq;

        console.log(
          `[WebRTC Signaling] Initial offer created (seq=${nextSeq}, peer=${entry.peerId})`
        );
        pushDebugLog('OFFER CREATED', `peer=${entry.peerId.slice(0, 6)} seq=${nextSeq}`);

        await setDoc(
          callDocRef,
          {
            participants: entry.callId.split('_'),
            updatedAt: serverTimestamp(),
            offers: {
              [participantId]: {
                type: 'offer',
                sdp: entry.pc.localDescription.sdp,
                fromId: participantId,
                seq: nextSeq,
              } satisfies SignalingSDP,
            },
          },
          { merge: true }
        );
      } catch (err) {
        console.error('[Zarko Studio WebRTC Offer Error]', err);
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `offer create/write failed peer=${entry.peerId.slice(0, 6)}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      } finally {
        entry.makingOffer = false;
      }
    },
    [roomId, participantId, pushDebugLog]
  );

  const closePeerConnection = useCallback(
    (peerId: string) => {
      const entry = peersRef.current.get(peerId);
      if (!entry) return;
      entry.unsubscribers.forEach((unsub) => {
        try {
          unsub();
        } catch {
          // ignore
        }
      });
      try {
        entry.pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(peerId);
      pushDebugLog('PEER', `Closed RTCPeerConnection for peer=${peerId.slice(0, 6)}`);
      reclassifyRemoteStreams(roomStateRef.current, true);
    },
    [pushDebugLog, reclassifyRemoteStreams]
  );

  // Map Offerer's or Answerer's 4 pre-negotiated transceivers to cam & cinema slots
  const bindTransceiverSenders = useCallback((entry: PeerEntry) => {
    const transceivers = entry.pc.getTransceivers();
    const audioTransceivers = transceivers.filter(
      (t) => (t.sender.track?.kind || t.receiver.track?.kind) === 'audio'
    );
    const videoTransceivers = transceivers.filter(
      (t) => (t.sender.track?.kind || t.receiver.track?.kind) === 'video'
    );

    entry.camAudioSender = audioTransceivers[0]?.sender ?? null;
    entry.cinemaAudioSender = audioTransceivers[1]?.sender ?? null;
    entry.camVideoSender = videoTransceivers[0]?.sender ?? null;
    entry.cinemaVideoSender = videoTransceivers[1]?.sender ?? null;

    entry.camSenders = [entry.camAudioSender, entry.camVideoSender].filter(
      (s): s is RTCRtpSender => Boolean(s)
    );
    entry.cinemaSenders = [entry.cinemaAudioSender, entry.cinemaVideoSender].filter(
      (s): s is RTCRtpSender => Boolean(s)
    );

    for (const t of transceivers) {
      if (t.direction !== 'sendrecv') {
        try {
          t.direction = 'sendrecv';
        } catch {
          // ignore if stopped
        }
      }
    }
  }, []);

  const createPeerConnection = useCallback(
    (peerId: string, peerDisplayName: string): PeerEntry => {
      const existing = peersRef.current.get(peerId);
      if (existing) {
        existing.displayName = peerDisplayName;
        return existing;
      }

      const callId = [participantId, peerId].sort().join('_');
      // Deterministic offerer selection: lexicographically smaller participantId always creates the offer
      const isOfferer = participantId < peerId;

      const pc = new RTCPeerConnection({
        iceServers: iceServersRef.current,
        iceCandidatePoolSize: 4,
      });

      const entry: PeerEntry = {
        peerId,
        displayName: peerDisplayName,
        pc,
        callId,
        isOfferer,
        suppressNegotiation: true,
        initialOfferCreated: false,
        hasCompletedInitialHandshake: false,
        makingOffer: false,
        localSeq: 0,
        lastHandledOfferSeq: 0,
        lastHandledOfferSdp: null,
        lastHandledAnswerSeq: 0,
        lastHandledAnswerSdp: null,
        pendingCandidates: [],
        camAudioSender: null,
        camVideoSender: null,
        cinemaAudioSender: null,
        cinemaVideoSender: null,
        camSenders: [],
        cinemaSenders: [],
        remoteCamStream: new MediaStream(),
        remoteCinemaStream: new MediaStream(),
        unsubscribers: [],
        signalQueue: Promise.resolve(),
        selectedCandidatePairType: 'none',
      };

      peersRef.current.set(peerId, entry);
      pushDebugLog(
        'PEER',
        `Created RTCPeerConnection peer=${peerId.slice(0, 6)} (${peerDisplayName}) role=${
          isOfferer ? 'OFFERER' : 'ANSWERER'
        }`
      );

      // Offerer adds all local tracks & 4 sendrecv slots BEFORE creating the first offer
      if (isOfferer) {
        const camStream = localCamStreamRef.current;
        const cinemaStream = localCinemaStreamRef.current;
        const camMsidStream = camStream || new MediaStream();
        const cinemaMsidStream = cinemaStream || new MediaStream();

        const camAudioTrack = camStream?.getAudioTracks()[0] ?? null;
        const camVideoTrack = camStream?.getVideoTracks()[0] ?? null;
        const cinemaAudioTrack = cinemaStream?.getAudioTracks()[0] ?? null;
        const cinemaVideoTrack = cinemaStream?.getVideoTracks()[0] ?? null;

        try {
          const tCamAudio = pc.addTransceiver(camAudioTrack ?? 'audio', {
            direction: 'sendrecv',
            streams: [camMsidStream],
          });
          const tCamVideo = pc.addTransceiver(camVideoTrack ?? 'video', {
            direction: 'sendrecv',
            streams: [camMsidStream],
          });
          const tCinemaAudio = pc.addTransceiver(cinemaAudioTrack ?? 'audio', {
            direction: 'sendrecv',
            streams: [cinemaMsidStream],
          });
          const tCinemaVideo = pc.addTransceiver(cinemaVideoTrack ?? 'video', {
            direction: 'sendrecv',
            streams: [cinemaMsidStream],
          });

          entry.camAudioSender = tCamAudio.sender;
          entry.camVideoSender = tCamVideo.sender;
          entry.cinemaAudioSender = tCinemaAudio.sender;
          entry.cinemaVideoSender = tCinemaVideo.sender;
          entry.camSenders = [tCamAudio.sender, tCamVideo.sender];
          entry.cinemaSenders = [tCinemaAudio.sender, tCinemaVideo.sender];
        } catch (err) {
          pushDebugLog(
            'ERROR',
            `Offerer pre-add transceivers failed: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }

      const callDocRef = doc(db, 'rooms', roomId, 'calls', callId);
      const offerCandidatesRef = collection(db, 'rooms', roomId, 'calls', callId, 'offerCandidates');
      const answerCandidatesRef = collection(db, 'rooms', roomId, 'calls', callId, 'answerCandidates');

      pc.onicecandidate = (event) => {
        if (!event.candidate) {
          console.log(`[WebRTC ICE] Finished gathering local candidates for peer ${peerId}`);
          return;
        }
        const targetCol = isOfferer ? offerCandidatesRef : answerCandidatesRef;
        addDoc(targetCol, {
          ...event.candidate.toJSON(),
          fromId: participantId,
        })
          .then(() => {
            pushDebugLog(
              'ICE SENT',
              `to=${peerId.slice(0, 6)} type=${event.candidate?.type || 'unknown'}`
            );
          })
          .catch((err) => {
            console.error('[Zarko Studio ICE Candidate Write Error]', err);
            const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
            pushDebugLog(
              label,
              `ICE write failed: ${err instanceof Error ? err.message : String(err)}`
            );
          });
      };

      pc.onicegatheringstatechange = () => {
        console.log(`[WebRTC ICE Gathering] peer=${peerId} state=${pc.iceGatheringState}`);
        bumpDebugRevision();
      };

      pc.onsignalingstatechange = () => {
        console.log(`[WebRTC Signaling] peer=${peerId} state=${pc.signalingState}`);
        bumpDebugRevision();
        if (pc.signalingState === 'stable') {
          applyPendingQualityToCinemaSenders(entry);
        }
      };

      // Strictly guarded: NEVER renegotiates after the initial connection is initiated
      pc.onnegotiationneeded = async () => {
        if (entry.suppressNegotiation) {
          return;
        }
        if (!isOfferer) {
          pushDebugLog(
            'NEGOTIATION',
            `Ignored onnegotiationneeded peer=${peerId.slice(0, 6)} (answerer)`
          );
          return;
        }
        if (entry.initialOfferCreated || entry.hasCompletedInitialHandshake) {
          pushDebugLog(
            'NEGOTIATION',
            `Guarded onnegotiationneeded peer=${peerId.slice(0, 6)} (already negotiated)`
          );
          return;
        }
        entry.initialOfferCreated = true;
        pushDebugLog('NEGOTIATION', `Initial onnegotiationneeded peer=${peerId.slice(0, 6)}`);
        await sendOfferToFirestore(entry);
      };

      pc.ontrack = (event) => {
        const transceivers = pc.getTransceivers();
        const sameKindTransceivers = transceivers.filter(
          (t) => (t.receiver.track?.kind || t.sender.track?.kind) === event.track.kind
        );
        const slotIndex = sameKindTransceivers.indexOf(event.transceiver);
        const isCinemaSlot = slotIndex >= 1;
        const targetStream = isCinemaSlot ? entry.remoteCinemaStream : entry.remoteCamStream;

        replaceStreamTrackOfKind(targetStream, event.track);

        console.log(
          `[WebRTC Track] ontrack peer=${peerId} kind=${event.track.kind} slot=${
            isCinemaSlot ? 'cinema' : 'cam'
          } muted=${event.track.muted} enabled=${event.track.enabled}`
        );
        pushDebugLog(
          'ONTRACK',
          `peer=${peerId.slice(0, 6)} kind=${event.track.kind} slot=${
            isCinemaSlot ? 'cinema' : 'cam'
          } muted=${event.track.muted} enabled=${event.track.enabled}`
        );

        event.track.onunmute = () => {
          console.log(`[WebRTC Track] Remote track unmuted peer=${peerId} kind=${event.track.kind}`);
          pushDebugLog(
            'TRACK',
            `peer=${peerId.slice(0, 6)} ${event.track.kind} (${isCinemaSlot ? 'cinema' : 'cam'}) unmuted`
          );
          reclassifyRemoteStreams(roomStateRef.current, true);
        };

        event.track.onmute = () => {
          bumpDebugRevision();
        };

        event.track.onended = () => {
          console.log(`[WebRTC Track] Remote track ended peer=${peerId} kind=${event.track.kind}`);
          if (targetStream.getTracks().some((t) => t.id === event.track.id)) {
            targetStream.removeTrack(event.track);
          }
          reclassifyRemoteStreams(roomStateRef.current, true);
        };

        reclassifyRemoteStreams(roomStateRef.current, true);
      };

      pc.onconnectionstatechange = () => {
        console.log(`[WebRTC Connection State] peer=${peerId} connectionState=${pc.connectionState}`);
        pushDebugLog('CONN STATE', `peer=${peerId.slice(0, 6)} connection=${pc.connectionState}`);
        if (pc.connectionState === 'connected') {
          const receivers = pc.getReceivers();
          const hasRemoteAudioTrack = receivers.some(
            (r) => r.track && r.track.kind === 'audio' && r.track.readyState === 'live'
          );
          if (!hasRemoteAudioTrack) {
            console.error(
              `[Zarko Studio Audio Error] Connected to peer ${peerId}, but no live remote audio track was received.`
            );
          }
        } else if (pc.connectionState === 'failed') {
          console.error(`[WebRTC Connection State] Peer ${peerId} connection failed.`);
        }
      };

      pc.oniceconnectionstatechange = () => {
        console.log(`[WebRTC ICE State] peer=${peerId} iceConnectionState=${pc.iceConnectionState}`);
        pushDebugLog('ICE STATE', `peer=${peerId.slice(0, 6)} ice=${pc.iceConnectionState}`);
        if (pc.iceConnectionState === 'failed') {
          console.error(`[WebRTC ICE State] ICE failed for peer=${peerId}`);
        }
      };

      const unsubCallDoc = onSnapshot(
        callDocRef,
        (snapshot) => {
          const data = snapshot.data();
          if (!data || pc.signalingState === 'closed') return;

          entry.signalQueue = entry.signalQueue
            .then(async () => {
              if (pc.signalingState === 'closed') return;

              // Answerer handles incoming offers (Offerer ignores incoming offers to prevent glare)
              const offersMap = (data.offers || {}) as Record<string, SignalingSDP | undefined>;
              const offer = offersMap[peerId];
              if (offer && offer.fromId === peerId) {
                if (isOfferer) {
                  if (offer.seq > entry.lastHandledOfferSeq) {
                    entry.lastHandledOfferSeq = offer.seq;
                    pushDebugLog(
                      'GLARE IGNORED',
                      `Ignored offer seq=${offer.seq} from peer=${peerId.slice(0, 6)} (we are offerer)`
                    );
                  }
                } else if (
                  offer.seq <= entry.lastHandledOfferSeq ||
                  offer.sdp === entry.lastHandledOfferSdp
                ) {
                  // Duplicate offer -> ignore silently
                } else if (pc.signalingState !== 'stable' || entry.makingOffer) {
                  pushDebugLog(
                    'GLARE IGNORED',
                    `Ignored glare offer seq=${offer.seq} in state=${pc.signalingState}`
                  );
                } else {
                  entry.lastHandledOfferSeq = offer.seq;
                  entry.lastHandledOfferSdp = offer.sdp;
                  console.log(
                    `[WebRTC Signaling] Received offer seq=${offer.seq} from peer=${peerId}, creating answer...`
                  );
                  pushDebugLog('OFFER RECEIVED', `peer=${peerId.slice(0, 6)} seq=${offer.seq}`);
                  try {
                    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });

                    // Bind transceiver senders & attach ALL local tracks BEFORE creating the answer
                    bindTransceiverSenders(entry);
                    await syncLocalTracksToPeer(entry);

                    for (const candidate of entry.pendingCandidates) {
                      try {
                        await pc.addIceCandidate(new RTCIceCandidate(candidate));
                        pushDebugLog(
                          'ICE ADDED',
                          `flushed queued candidate from peer=${peerId.slice(0, 6)}`
                        );
                      } catch (iceErr) {
                        console.error('[Zarko Studio Buffered ICE Error]', iceErr);
                        pushDebugLog(
                          'ERROR',
                          `buffered ICE failed: ${
                            iceErr instanceof Error ? iceErr.message : String(iceErr)
                          }`
                        );
                      }
                    }
                    entry.pendingCandidates = [];

                    const answerDesc = await pc.createAnswer();
                    await pc.setLocalDescription(answerDesc);
                    entry.hasCompletedInitialHandshake = true;

                    if (pc.localDescription) {
                      pushDebugLog('ANSWER CREATED', `peer=${peerId.slice(0, 6)} seq=${offer.seq}`);
                      await setDoc(
                        callDocRef,
                        {
                          updatedAt: serverTimestamp(),
                          answers: {
                            [participantId]: {
                              type: 'answer',
                              sdp: pc.localDescription.sdp,
                              fromId: participantId,
                              seq: offer.seq,
                            } satisfies SignalingSDP,
                          },
                        },
                        { merge: true }
                      );
                      console.log(
                        `[WebRTC Signaling] Sent answer seq=${offer.seq} to peer=${peerId}`
                      );
                    }

                    applyPendingQualityToCinemaSenders(entry);
                    reclassifyRemoteStreams(roomStateRef.current, true);
                  } catch (err) {
                    console.error('[Zarko Studio WebRTC Answer Error]', err);
                    const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
                    pushDebugLog(
                      label,
                      `answer error peer=${peerId.slice(0, 6)}: ${
                        err instanceof Error ? err.message : String(err)
                      }`
                    );
                  }
                }
              }

              // Offerer handles incoming answers (ignores duplicate or wrong-state answers)
              const answersMap = (data.answers || {}) as Record<string, SignalingSDP | undefined>;
              const answer = answersMap[peerId];
              if (isOfferer && answer && answer.fromId === peerId) {
                if (
                  answer.seq <= entry.lastHandledAnswerSeq ||
                  answer.sdp === entry.lastHandledAnswerSdp
                ) {
                  // Duplicate answer -> ignore
                } else if (
                  answer.seq !== entry.localSeq ||
                  pc.signalingState !== 'have-local-offer'
                ) {
                  pushDebugLog(
                    'GLARE IGNORED',
                    `Ignored stale/unexpected answer seq=${answer.seq} (localSeq=${entry.localSeq}, state=${pc.signalingState})`
                  );
                } else {
                  entry.lastHandledAnswerSeq = answer.seq;
                  entry.lastHandledAnswerSdp = answer.sdp;
                  console.log(
                    `[WebRTC Signaling] Received answer seq=${answer.seq} from peer=${peerId}`
                  );
                  pushDebugLog('ANSWER RECEIVED', `peer=${peerId.slice(0, 6)} seq=${answer.seq}`);
                  try {
                    await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
                    entry.hasCompletedInitialHandshake = true;
                    for (const candidate of entry.pendingCandidates) {
                      try {
                        await pc.addIceCandidate(new RTCIceCandidate(candidate));
                        pushDebugLog(
                          'ICE ADDED',
                          `flushed queued candidate from peer=${peerId.slice(0, 6)}`
                        );
                      } catch (iceErr) {
                        console.error('[Zarko Studio Buffered ICE Error]', iceErr);
                        pushDebugLog(
                          'ERROR',
                          `buffered ICE failed: ${
                            iceErr instanceof Error ? iceErr.message : String(iceErr)
                          }`
                        );
                      }
                    }
                    entry.pendingCandidates = [];

                    applyPendingQualityToCinemaSenders(entry);
                    reclassifyRemoteStreams(roomStateRef.current, true);
                  } catch (err) {
                    console.error('[Zarko Studio WebRTC Set Remote Answer Error]', err);
                    pushDebugLog(
                      'ERROR',
                      `setRemoteDescription(answer) failed: ${
                        err instanceof Error ? err.message : String(err)
                      }`
                    );
                  }
                }
              }
            })
            .catch((err) => {
              console.error('[Zarko Studio Signal Queue Error]', err);
              pushDebugLog(
                'ERROR',
                `signalQueue error: ${err instanceof Error ? err.message : String(err)}`
              );
            });
        },
        (err) => {
          console.error('[Zarko Studio Call Doc Listener Error]', err);
          const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
          pushDebugLog(
            label,
            `callDoc snapshot error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      );

      const remoteCandidatesCol = isOfferer ? answerCandidatesRef : offerCandidatesRef;
      const unsubCandidates = onSnapshot(
        remoteCandidatesCol,
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type !== 'added') return;
            const cData = change.doc.data();
            if (!cData || cData.fromId === participantId) return;

            const candidateInit: RTCIceCandidateInit = {
              candidate: cData.candidate,
              sdpMid: cData.sdpMid ?? null,
              sdpMLineIndex: cData.sdpMLineIndex ?? null,
              usernameFragment: cData.usernameFragment ?? null,
            };

            if (pc.remoteDescription && pc.remoteDescription.type) {
              pc.addIceCandidate(new RTCIceCandidate(candidateInit))
                .then(() => {
                  console.log(`[WebRTC ICE] Added remote ICE candidate from peer=${peerId}`);
                  pushDebugLog('ICE ADDED', `from=${peerId.slice(0, 6)}`);
                })
                .catch((err) => {
                  console.error(
                    `[WebRTC ICE] Failed adding remote candidate from peer=${peerId}:`,
                    err
                  );
                  pushDebugLog(
                    'ERROR',
                    `addIceCandidate failed: ${err instanceof Error ? err.message : String(err)}`
                  );
                });
            } else {
              console.log(
                `[WebRTC ICE] Buffered remote ICE candidate from peer=${peerId} (awaiting remoteDescription)`
              );
              entry.pendingCandidates.push(candidateInit);
              pushDebugLog(
                'ICE QUEUED',
                `from=${peerId.slice(0, 6)} pending=${entry.pendingCandidates.length}`
              );
            }
          });
        },
        (err) => {
          console.error('[Zarko Studio ICE Candidate Listener Error]', err);
          const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
          pushDebugLog(
            label,
            `ICE listener error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      );

      entry.unsubscribers.push(unsubCallDoc, unsubCandidates);
      entry.suppressNegotiation = false;

      // Offerer creates the single initial offer immediately after all local tracks are attached
      if (isOfferer) {
        Promise.resolve().then(() => {
          if (
            peersRef.current.get(peerId) === entry &&
            !entry.initialOfferCreated &&
            !entry.makingOffer &&
            pc.signalingState === 'stable'
          ) {
            entry.initialOfferCreated = true;
            void sendOfferToFirestore(entry);
          }
        });
      }

      return entry;
    },
    [
      participantId,
      roomId,
      applyPendingQualityToCinemaSenders,
      bindTransceiverSenders,
      bumpDebugRevision,
      pushDebugLog,
      reclassifyRemoteStreams,
      sendOfferToFirestore,
      syncLocalTracksToPeer,
    ]
  );

  // Poll getStats() for selected ICE candidate pair type (host / srflx / relay)
  const refreshDebugStats = useCallback(async () => {
    for (const entry of peersRef.current.values()) {
      if (entry.pc.signalingState === 'closed') continue;
      try {
        const stats = await entry.pc.getStats();
        type CandidatePairStat = RTCStats & {
          localCandidateId?: string;
          remoteCandidateId?: string;
          state?: string;
          nominated?: boolean;
        };
        let selectedPairId: string | null = null;
        let nominatedPair: CandidatePairStat | null = null;

        stats.forEach((report) => {
          if (report.type === 'transport' && 'selectedCandidatePairId' in report) {
            const id = (report as { selectedCandidatePairId?: unknown }).selectedCandidatePairId;
            if (typeof id === 'string' && id) {
              selectedPairId = id;
            }
          }
        });

        if (selectedPairId && stats.has(selectedPairId)) {
          nominatedPair = stats.get(selectedPairId) as CandidatePairStat;
        }

        if (!nominatedPair) {
          let fallbackPair: CandidatePairStat | null = null;
          stats.forEach((report) => {
            if (report.type === 'candidate-pair') {
              const pair = report as CandidatePairStat;
              if (pair.nominated) {
                fallbackPair = pair;
              } else if (!fallbackPair && pair.state === 'succeeded') {
                fallbackPair = pair;
              }
            }
          });
          nominatedPair = fallbackPair;
        }

        const activePair: CandidatePairStat | null = nominatedPair;
        if (activePair) {
          const localCand = activePair.localCandidateId
            ? (stats.get(activePair.localCandidateId) as
                | { candidateType?: string }
                | undefined)
            : undefined;
          const remoteCand = activePair.remoteCandidateId
            ? (stats.get(activePair.remoteCandidateId) as
                | { candidateType?: string }
                | undefined)
            : undefined;
          const localType = localCand?.candidateType || 'unknown';
          const remoteType = remoteCand?.candidateType || 'unknown';
          entry.selectedCandidatePairType =
            localType === remoteType ? localType : `local:${localType} / remote:${remoteType}`;
        } else {
          entry.selectedCandidatePairType = 'none';
        }
      } catch (err) {
        entry.selectedCandidatePairType = 'stats-error';
        pushDebugLog(
          'ERROR',
          `getStats failed peer=${entry.peerId.slice(0, 6)}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
    setDebugRevision((r) => r + 1);
  }, [pushDebugLog]);

  // Initialize TURN/ICE config, local mic/camera, join room in Firestore, heartbeat, and real-time sync
  useEffect(() => {
    let cancelled = false;
    cleanedUpRef.current = false;
    seenMessageIdsRef.current.clear();
    initialMessagesLoadedRef.current = false;

    const unsubscribers: Unsubscribe[] = [];
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let stalenessTimer: ReturnType<typeof setInterval> | undefined;
    const participantDocRef = doc(db, 'rooms', roomId, 'participants', participantId);
    const roomDocRef = doc(db, 'rooms', roomId);

    const removeParticipantBestEffort = (useKeepaliveFetch = false) => {
      deleteDoc(participantDocRef).catch((err) => {
        console.error('[Zarko Studio Participant Cleanup Error]', err);
      });
      if (useKeepaliveFetch && typeof fetch === 'function') {
        try {
          fetch(buildParticipantRestDeleteUrl(roomId, participantId), {
            method: 'DELETE',
            keepalive: true,
          }).catch(() => {});
        } catch {
          // ignore network errors during unload
        }
      }
    };

    const cleanupAll = () => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (stalenessTimer) clearInterval(stalenessTimer);
      unsubscribers.forEach((u) => {
        try {
          u();
        } catch {
          // ignore
        }
      });
      for (const peerId of Array.from(peersRef.current.keys())) {
        closePeerConnection(peerId);
      }
      localCamStreamRef.current?.getTracks().forEach((t) => t.stop());
      localCinemaStreamRef.current?.getTracks().forEach((t) => t.stop());
      localCamStreamRef.current = null;
      localCinemaStreamRef.current = null;
      removeParticipantBestEffort(true);
    };

    const handlePageHideOrUnload = () => {
      removeParticipantBestEffort(true);
    };

    window.addEventListener('beforeunload', handlePageHideOrUnload);
    window.addEventListener('pagehide', handlePageHideOrUnload);

    const init = async () => {
      // 1. Load ICE servers (Google STUN + runtime Metered TURN credentials)
      const resolvedIce = await resolveIceServers();
      if (cancelled) return;
      iceServersRef.current = resolvedIce.iceServers;
      iceConfigSummaryRef.current = resolvedIce.summary;
      pushDebugLog(
        'ICE CONFIG',
        `Loaded STUN=${resolvedIce.summary.stunCount} TURN=${resolvedIce.summary.turnCount} user=${
          resolvedIce.summary.hasTurnUsername ? 'yes' : 'no'
        } cred=${resolvedIce.summary.hasTurnCredential ? 'yes' : 'no'}${
          resolvedIce.note ? ` (${resolvedIce.note})` : ''
        }`
      );
      if (resolvedIce.summary.turnWarning) {
        pushDebugLog('WARNING', resolvedIce.summary.turnWarning);
      }

      // 2. Verify room in Firestore
      let roomSnap;
      try {
        roomSnap = await getDoc(roomDocRef);
      } catch (err) {
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `getDoc(room) failed: ${err instanceof Error ? err.message : String(err)}`
        );
        if (!cancelled) {
          setJoinError(formatFirebaseError(err, 'Unable to connect to the room.'));
        }
        return;
      }

      if (cancelled) return;
      if (!roomSnap.exists() || roomSnap.data()?.active === false) {
        setJoinError('Room not found.');
        return;
      }

      const initialRoomData = roomSnap.data();

      // 3. Acquire local mic/camera BEFORE creating any peer connections or offers
      let stream: MediaStream | null = null;
      if (initialMicOn || initialCamOn) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: initialMicOn ? true : false,
            video: initialCamOn
              ? {
                  width: { ideal: 640 },
                  height: { ideal: 360 },
                  frameRate: { ideal: 30 },
                }
              : false,
          });
        } catch (firstErr) {
          pushDebugLog(
            'MEDIA ERROR',
            `initial getUserMedia failed: ${
              firstErr instanceof Error ? firstErr.message : String(firstErr)
            }`
          );
          if (initialMicOn) {
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: true,
                video: false,
              });
              setCamOn(false);
              if (initialCamOn) {
                setMediaNotice(formatMediaPermissionError(firstErr, 'Camera'));
              }
            } catch (audioErr) {
              setMicOn(false);
              setCamOn(false);
              setMediaNotice(formatMediaPermissionError(audioErr, 'Microphone/Camera'));
            }
          } else {
            setCamOn(false);
            setMediaNotice(formatMediaPermissionError(firstErr, 'Camera'));
          }
        }
      }

      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      if (stream) {
        if (initialMicOn && stream.getAudioTracks().length === 0) {
          console.error('[Zarko Studio Audio Error] getUserMedia succeeded without any audio track.');
        }
        updateLocalCamStream(stream);
      }

      const hasLiveAudio = Boolean(stream?.getAudioTracks().some((t) => t.enabled));
      const hasLiveVideo = Boolean(stream?.getVideoTracks().some((t) => t.enabled));
      const amHost = initialRoomData.hostId === participantId;

      const initialPlayback: PlaybackState = initialRoomData.playback || {
        isPlaying: false,
        position: 0,
        playbackRate: 1,
        updatedAt: Date.now(),
      };
      const initialMediaSource: MediaSource = initialRoomData.mediaSource || { type: 'none' };

      const seedState: RoomState = {
        roomId,
        hostId: typeof initialRoomData.hostId === 'string' ? initialRoomData.hostId : participantId,
        guestsCanControl: Boolean(initialRoomData.guestsCanControl),
        participants: [],
        mediaSource: initialMediaSource,
        playback: initialPlayback,
        messages: [],
        serverTime: Date.now(),
      };
      roomStateRef.current = seedState;
      setRoomState(seedState);

      try {
        const now = Date.now();
        await setDoc(participantDocRef, {
          id: participantId,
          name: displayName.trim().slice(0, 32) || 'Guest',
          isHost: amHost,
          micOn: hasLiveAudio,
          camOn: hasLiveVideo,
          isPresenting: false,
          camStreamId: stream?.id || null,
          cinemaStreamId: null,
          joinedAt: now,
          lastSeen: serverTimestamp(),
        });
      } catch (err) {
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `join setDoc(participant) failed: ${err instanceof Error ? err.message : String(err)}`
        );
        if (!cancelled) {
          setJoinError(formatFirebaseError(err, 'Unable to join this room.'));
        }
        return;
      }

      if (cancelled) {
        removeParticipantBestEffort(true);
        return;
      }

      // Heartbeat every 10 seconds using serverTimestamp() so clocks never drift across devices
      heartbeatTimer = setInterval(() => {
        updateDoc(participantDocRef, { lastSeen: serverTimestamp() }).catch((err) => {
          const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
          pushDebugLog(
            label,
            `heartbeat update failed: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      }, HEARTBEAT_INTERVAL_MS);

      const reconcileParticipants = (rawList: Participant[]) => {
        const selfDoc = rawList.find((p) => p.id === participantId);
        if (selfDoc && typeof selfDoc.lastSeen === 'number' && selfDoc.lastSeen > 0) {
          serverClockOffsetMsRef.current = selfDoc.lastSeen - Date.now();
        }
        const serverNow = Date.now() + serverClockOffsetMsRef.current;
        rawParticipantsRef.current = rawList;

        const activeParticipants = rawList.filter((p) => {
          if (p.id === participantId) return true;
          if (typeof p.lastSeen === 'number' && p.lastSeen > 0) {
            return serverNow - p.lastSeen <= STALE_PARTICIPANT_MS;
          }
          return true;
        });

        const base = roomStateRef.current || seedState;
        let nextHostId = base.hostId;
        if (
          activeParticipants.length > 0 &&
          !activeParticipants.some((p) => p.id === nextHostId)
        ) {
          const promoted = activeParticipants[0];
          nextHostId = promoted.id;
          if (promoted.id === participantId) {
            updateDoc(roomDocRef, { hostId: participantId }).catch(() => {});
            updateDoc(participantDocRef, { isHost: true }).catch(() => {});
          }
        }

        const normalizedParticipants = activeParticipants.map((p) => ({
          ...p,
          isHost: p.id === nextHostId,
        }));

        const next: RoomState = {
          ...base,
          hostId: nextHostId,
          participants: normalizedParticipants,
        };
        roomStateRef.current = next;
        setRoomState(next);

        const activeIds = new Set(activeParticipants.map((p) => p.id));
        for (const p of activeParticipants) {
          if (p.id !== participantId) {
            createPeerConnection(p.id, p.name);
          }
        }
        for (const existingPeerId of Array.from(peersRef.current.keys())) {
          if (!activeIds.has(existingPeerId)) {
            closePeerConnection(existingPeerId);
          }
        }
        reclassifyRemoteStreams(next);
        setDebugRevision((r) => r + 1);
      };

      stalenessTimer = setInterval(() => {
        if (rawParticipantsRef.current.length > 0) {
          reconcileParticipants(rawParticipantsRef.current);
        }
      }, HEARTBEAT_INTERVAL_MS);

      const unsubRoom = onSnapshot(
        roomDocRef,
        (snap) => {
          if (!snap.exists() || snap.data()?.active === false) {
            setJoinError('Room not found.');
            return;
          }
          const data = snap.data();
          const base = roomStateRef.current || seedState;
          const next: RoomState = {
            ...base,
            hostId: typeof data.hostId === 'string' ? data.hostId : base.hostId,
            guestsCanControl: Boolean(data.guestsCanControl),
            mediaSource: (data.mediaSource as MediaSource) || { type: 'none' },
            playback: (data.playback as PlaybackState) || base.playback,
            serverTime: Date.now(),
          };
          roomStateRef.current = next;
          setRoomState(next);
          reclassifyRemoteStreams(next);
        },
        (err) => {
          const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
          pushDebugLog(
            label,
            `room snapshot error: ${err instanceof Error ? err.message : String(err)}`
          );
          setJoinError(formatFirebaseError(err, 'Lost connection to room.'));
        }
      );

      const participantsQuery = query(
        collection(db, 'rooms', roomId, 'participants'),
        orderBy('joinedAt', 'asc')
      );
      const unsubParticipants = onSnapshot(
        participantsQuery,
        (snap) => {
          const rawList: Participant[] = snap.docs.map((d) => {
            const raw = d.data() as Record<string, unknown>;
            const parsedLastSeen = parseLastSeenMs(raw.lastSeen);
            const isLocalPending = snap.metadata.hasPendingWrites && d.id === participantId;
            return {
              id: d.id,
              name: typeof raw.name === 'string' ? raw.name : 'Guest',
              isHost: Boolean(raw.isHost),
              micOn: Boolean(raw.micOn),
              camOn: Boolean(raw.camOn),
              isPresenting: Boolean(raw.isPresenting),
              camStreamId: typeof raw.camStreamId === 'string' ? raw.camStreamId : null,
              cinemaStreamId: typeof raw.cinemaStreamId === 'string' ? raw.cinemaStreamId : null,
              joinedAt: typeof raw.joinedAt === 'number' ? raw.joinedAt : Date.now(),
              lastSeen:
                parsedLastSeen ??
                (isLocalPending ? Date.now() + serverClockOffsetMsRef.current : undefined),
            };
          });
          reconcileParticipants(rawList);
        },
        (err) => {
          console.error('[Zarko Studio Participants Listener Error]', err);
          const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
          pushDebugLog(
            label,
            `participants snapshot error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      );

      const messagesQuery = query(
        collection(db, 'rooms', roomId, 'messages'),
        orderBy('timestamp', 'asc'),
        limitToLast(150)
      );
      const unsubMessages = onSnapshot(
        messagesQuery,
        (snap) => {
          const nextMessages: ChatMessage[] = snap.docs.map((d) => {
            const m = d.data() as Omit<ChatMessage, 'id'>;
            return {
              id: d.id,
              senderId: m.senderId,
              senderName: m.senderName,
              text: m.text,
              timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
            };
          });

          if (!initialMessagesLoadedRef.current) {
            nextMessages.forEach((m) => seenMessageIdsRef.current.add(m.id));
            initialMessagesLoadedRef.current = true;
          } else {
            let newUnread = 0;
            for (const m of nextMessages) {
              if (!seenMessageIdsRef.current.has(m.id)) {
                seenMessageIdsRef.current.add(m.id);
                if (!isChatOpenRef.current && m.senderId !== participantId) {
                  newUnread += 1;
                }
              }
            }
            if (newUnread > 0) {
              setUnreadCount((c) => c + newUnread);
            }
          }

          const base = roomStateRef.current || seedState;
          const next: RoomState = { ...base, messages: nextMessages };
          roomStateRef.current = next;
          setRoomState(next);
        },
        (err) => {
          console.error('[Zarko Studio Messages Listener Error]', err);
          const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
          pushDebugLog(
            label,
            `messages snapshot error: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      );

      unsubscribers.push(unsubRoom, unsubParticipants, unsubMessages);
    };

    init();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handlePageHideOrUnload);
      window.removeEventListener('pagehide', handlePageHideOrUnload);
      cleanupAll();
    };
  }, [
    roomId,
    displayName,
    participantId,
    initialMicOn,
    initialCamOn,
    createPeerConnection,
    closePeerConnection,
    pushDebugLog,
    reclassifyRemoteStreams,
    updateLocalCamStream,
  ]);

  // Adaptive quality monitor when quality === 'auto' and presenting cinema stream
  useEffect(() => {
    if (quality !== 'auto' || !localCinemaStream) return;

    const timer = setInterval(async () => {
      let worstLossRatio = 0;
      let maxRtt = 0;

      for (const [peerId, peer] of peersRef.current.entries()) {
        for (const sender of peer.cinemaSenders) {
          if (!sender.track || sender.track.kind !== 'video') continue;
          try {
            const stats = await sender.getStats();
            stats.forEach((report) => {
              if (report.type === 'outbound-rtp' && report.kind === 'video') {
                const sent = Number(report.packetsSent || 0);
                const prev = prevPacketsLostRef.current.get(peerId) || { lost: 0, sent: 0 };
                prevPacketsLostRef.current.set(peerId, { lost: prev.lost, sent });
              }
              if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
                const totalLost = Number(report.packetsLost || 0);
                const rtt = Number(report.roundTripTime || 0);
                if (rtt > maxRtt) maxRtt = rtt;
                const prev = prevPacketsLostRef.current.get(peerId);
                if (prev && prev.sent > 0) {
                  const deltaLost = Math.max(0, totalLost - prev.lost);
                  const lossRatio = deltaLost / Math.max(1, prev.sent);
                  if (lossRatio > worstLossRatio) worstLossRatio = lossRatio;
                  prevPacketsLostRef.current.set(peerId, { lost: totalLost, sent: prev.sent });
                }
              }
            });
          } catch {
            // ignore stats read error
          }
        }
      }

      const current = autoBitrateRef.current;
      let nextBitrate = current.maxBitrateBps;
      let nextScale = current.scaleDownBy;

      if (worstLossRatio > 0.04 || maxRtt > 0.35) {
        nextBitrate = Math.max(1_800_000, Math.round(current.maxBitrateBps * 0.7));
        nextScale = nextBitrate < 3_000_000 ? 1.5 : 1;
      } else if (worstLossRatio < 0.01 && maxRtt < 0.15) {
        nextBitrate = Math.min(10_000_000, Math.round(current.maxBitrateBps * 1.2));
        nextScale = 1;
      }

      if (nextBitrate !== current.maxBitrateBps || nextScale !== current.scaleDownBy) {
        autoBitrateRef.current = { maxBitrateBps: nextBitrate, scaleDownBy: nextScale };
        for (const peer of peersRef.current.values()) {
          if (peer.pc.signalingState !== 'stable') continue;
          for (const sender of peer.cinemaSenders) {
            if (sender.track?.kind === 'video') {
              applyCinemaSenderQuality(sender, 'auto', autoBitrateRef.current);
            }
          }
        }
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [quality, localCinemaStream]);

  // Toggle Microphone
  const toggleMic = useCallback(async () => {
    setMediaNotice(null);
    let stream = localCamStreamRef.current;

    if (!micOn) {
      if (stream && stream.getAudioTracks().length > 0) {
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
        });
        updateLocalCamStream(stream);
        syncAllPeersTracks();
      } else {
        try {
          const audioStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
          });
          const audioTrack = audioStream.getAudioTracks()[0];
          if (audioTrack) {
            if (!stream) {
              stream = new MediaStream([audioTrack]);
            } else {
              stream.addTrack(audioTrack);
            }
            updateLocalCamStream(stream);
            syncAllPeersTracks();
          } else {
            console.error('[Zarko Studio Audio Error] Microphone stream has no audio track.');
          }
        } catch (err) {
          pushDebugLog(
            'MEDIA ERROR',
            `mic getUserMedia failed: ${err instanceof Error ? err.message : String(err)}`
          );
          setMediaNotice(formatMediaPermissionError(err, 'Microphone'));
          return;
        }
      }
      setMicOn(true);
      await updateMyParticipantDoc({
        micOn: true,
        camStreamId: localCamStreamRef.current?.id || null,
      });
    } else {
      stream?.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      if (stream) updateLocalCamStream(stream);
      setMicOn(false);
      await updateMyParticipantDoc({ micOn: false });
    }
  }, [micOn, pushDebugLog, syncAllPeersTracks, updateLocalCamStream, updateMyParticipantDoc]);

  // Toggle Camera
  const toggleCam = useCallback(async () => {
    setMediaNotice(null);
    let stream = localCamStreamRef.current;

    if (!camOn) {
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 360 },
            frameRate: { ideal: 30 },
          },
        });
        const videoTrack = videoStream.getVideoTracks()[0];
        if (videoTrack) {
          if (!stream) {
            stream = new MediaStream([videoTrack]);
          } else {
            stream.getVideoTracks().forEach((t) => {
              t.stop();
              stream?.removeTrack(t);
            });
            stream.addTrack(videoTrack);
          }
          updateLocalCamStream(stream);
          syncAllPeersTracks();
          setCamOn(true);
          await updateMyParticipantDoc({
            camOn: true,
            camStreamId: stream.id,
          });
        }
      } catch (err) {
        pushDebugLog(
          'MEDIA ERROR',
          `cam getUserMedia failed: ${err instanceof Error ? err.message : String(err)}`
        );
        setMediaNotice(formatMediaPermissionError(err, 'Camera'));
      }
    } else {
      if (stream) {
        stream.getVideoTracks().forEach((t) => {
          t.stop();
          stream?.removeTrack(t);
        });
        const remaining = stream.getTracks();
        const nextStream = remaining.length > 0 ? stream : null;
        updateLocalCamStream(nextStream);
        syncAllPeersTracks();
      }
      setCamOn(false);
      await updateMyParticipantDoc({
        camOn: false,
        camStreamId: localCamStreamRef.current?.id || null,
      });
    }
  }, [camOn, pushDebugLog, syncAllPeersTracks, updateLocalCamStream, updateMyParticipantDoc]);

  const setQuality = useCallback((nextQuality: QualityPreset) => {
    setQualityState(nextQuality);
    qualityRef.current = nextQuality;
    for (const peer of peersRef.current.values()) {
      if (peer.pc.signalingState !== 'stable') continue;
      for (const sender of peer.cinemaSenders) {
        if (sender.track?.kind === 'video') {
          applyCinemaSenderQuality(
            sender,
            nextQuality,
            nextQuality === 'auto' ? autoBitrateRef.current : undefined
          );
        }
      }
    }
  }, []);

  const setMediaSource = useCallback(
    async (source: MediaSource) => {
      if (source.type !== 'webrtc-file' && source.type !== 'webrtc-screen') {
        if (localCinemaStreamRef.current) {
          if (roomStateRef.current?.mediaSource.type === 'webrtc-screen') {
            localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
          }
          updateLocalCinemaStream(null);
          syncAllPeersTracks();
          await updateMyParticipantDoc({ cinemaStreamId: null, isPresenting: false });
        }
      }

      const isPresentingSource =
        source.type === 'webrtc-file' || source.type === 'webrtc-screen';
      const cleanSource: MediaSource = {
        type: source.type,
        ...(source.url ? { url: source.url.trim().slice(0, 2048) } : {}),
        ...(source.videoId ? { videoId: source.videoId.trim().slice(0, 64) } : {}),
        ...(source.title ? { title: source.title.trim().slice(0, 120) } : {}),
        ...(isPresentingSource
          ? { presenterId: participantId, presenterName: displayName }
          : {}),
      };

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          mediaSource: cleanSource,
          playback: {
            isPlaying: isPresentingSource,
            position: 0,
            playbackRate: 1,
            updatedAt: Date.now(),
          },
        });
      } catch (err) {
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `setMediaSource failed: ${err instanceof Error ? err.message : String(err)}`
        );
        setMediaNotice(formatFirebaseError(err, 'Could not update video source.'));
      }
    },
    [
      displayName,
      participantId,
      pushDebugLog,
      roomId,
      syncAllPeersTracks,
      updateLocalCinemaStream,
      updateMyParticipantDoc,
    ]
  );

  const stopCinemaStream = useCallback(
    async (clearRoomSource = true) => {
      const current = localCinemaStreamRef.current;
      if (current) {
        if (roomStateRef.current?.mediaSource.type === 'webrtc-screen') {
          current.getTracks().forEach((t) => t.stop());
        }
        updateLocalCinemaStream(null);
        syncAllPeersTracks();
        await updateMyParticipantDoc({ cinemaStreamId: null, isPresenting: false });
      }
      if (clearRoomSource) {
        await setMediaSource({ type: 'none' });
      }
    },
    [setMediaSource, syncAllPeersTracks, updateLocalCinemaStream, updateMyParticipantDoc]
  );

  const startScreenShare = useCallback(async () => {
    setMediaNotice(null);
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaNotice('Screen sharing is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia(
        getDisplayMediaConstraints(qualityRef.current)
      );

      if (stream.getAudioTracks().length === 0) {
        console.error(
          '[Zarko Studio Screen Audio Error] getDisplayMedia returned no audio track. Share a browser tab with "Share tab audio" enabled.'
        );
        setMediaNotice(
          'Screen shared without audio. To stream movie sound, share a browser tab and enable "Share tab audio".'
        );
      }

      if (localCinemaStreamRef.current) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      updateLocalCinemaStream(stream);
      syncAllPeersTracks();

      await updateMyParticipantDoc({
        cinemaStreamId: stream.id,
        isPresenting: true,
      });

      await setMediaSource({
        type: 'webrtc-screen',
        title: 'Shared Screen',
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          stopCinemaStream(true);
        };
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        pushDebugLog(
          'MEDIA ERROR',
          `getDisplayMedia failed: ${err instanceof Error ? err.message : String(err)}`
        );
        setMediaNotice(formatMediaPermissionError(err, 'Screen sharing'));
      }
    }
  }, [
    pushDebugLog,
    setMediaSource,
    stopCinemaStream,
    syncAllPeersTracks,
    updateLocalCinemaStream,
    updateMyParticipantDoc,
  ]);

  const startLocalFileBroadcast = useCallback(
    async (fileName: string, capturedStream: MediaStream) => {
      setMediaNotice(null);
      if (
        localCinemaStreamRef.current &&
        roomStateRef.current?.mediaSource.type === 'webrtc-screen'
      ) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      if (capturedStream.getAudioTracks().length === 0) {
        console.error(
          '[Zarko Studio File Audio Error] Local video captureStream has no audio track yet.'
        );
      }

      capturedStream.addEventListener('addtrack', () => {
        if (localCinemaStreamRef.current === capturedStream) {
          syncAllPeersTracks();
        }
      });

      updateLocalCinemaStream(capturedStream);
      syncAllPeersTracks();

      await updateMyParticipantDoc({
        cinemaStreamId: capturedStream.id,
        isPresenting: true,
      });

      await setMediaSource({
        type: 'webrtc-file',
        title: fileName,
      });
    },
    [setMediaSource, syncAllPeersTracks, updateLocalCinemaStream, updateMyParticipantDoc]
  );

  const emitPlaybackUpdate = useCallback(
    async (payload: PlaybackUpdatePayload) => {
      const current = roomStateRef.current?.playback || {
        isPlaying: false,
        position: 0,
        playbackRate: 1,
        updatedAt: Date.now(),
      };
      const now = Date.now();
      const estimatedPos = current.isPlaying
        ? current.position + ((now - current.updatedAt) / 1000) * current.playbackRate
        : current.position;

      const nextPlayback: PlaybackState = {
        isPlaying: typeof payload.isPlaying === 'boolean' ? payload.isPlaying : current.isPlaying,
        position:
          typeof payload.position === 'number' && Number.isFinite(payload.position) && payload.position >= 0
            ? payload.position
            : Math.max(0, estimatedPos),
        playbackRate:
          typeof payload.playbackRate === 'number' && Number.isFinite(payload.playbackRate)
            ? payload.playbackRate
            : current.playbackRate,
        updatedAt: now,
      };

      try {
        await updateDoc(doc(db, 'rooms', roomId), { playback: nextPlayback });
      } catch (err) {
        console.error('[Zarko Studio Playback Sync Error]', err);
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `playback update failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [pushDebugLog, roomId]
  );

  const emitPlaybackHeartbeat = useCallback(
    async (payload: { position: number; isPlaying: boolean; playbackRate: number }) => {
      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          playback: {
            isPlaying: payload.isPlaying,
            position: payload.position,
            playbackRate: payload.playbackRate,
            updatedAt: Date.now(),
          },
        });
      } catch (err) {
        console.error('[Zarko Studio Playback Heartbeat Error]', err);
      }
    },
    [roomId]
  );

  const toggleGuestControl = useCallback(
    async (allow: boolean) => {
      try {
        await updateDoc(doc(db, 'rooms', roomId), { guestsCanControl: Boolean(allow) });
      } catch (err) {
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `toggleGuestControl failed: ${err instanceof Error ? err.message : String(err)}`
        );
        setMediaNotice(formatFirebaseError(err, 'Unable to update guest permissions.'));
      }
    },
    [pushDebugLog, roomId]
  );

  const sendChatMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim().slice(0, 1000);
      if (!trimmed) return;
      try {
        await addDoc(collection(db, 'rooms', roomId, 'messages'), {
          senderId: participantId,
          senderName: displayName,
          text: trimmed,
          timestamp: Date.now(),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        const label = isFirestorePermissionError(err) ? 'FIRESTORE PERMISSION' : 'ERROR';
        pushDebugLog(
          label,
          `sendChatMessage failed: ${err instanceof Error ? err.message : String(err)}`
        );
        setMediaNotice(formatFirebaseError(err, 'Failed to send chat message.'));
      }
    },
    [displayName, participantId, pushDebugLog, roomId]
  );

  const leaveRoom = useCallback(async () => {
    if (cleanedUpRef.current) return;
    cleanedUpRef.current = true;
    for (const peerId of Array.from(peersRef.current.keys())) {
      closePeerConnection(peerId);
    }
    localCamStreamRef.current?.getTracks().forEach((t) => t.stop());
    localCinemaStreamRef.current?.getTracks().forEach((t) => t.stop());
    localCamStreamRef.current = null;
    localCinemaStreamRef.current = null;
    try {
      await deleteDoc(doc(db, 'rooms', roomId, 'participants', participantId));
    } catch (err) {
      console.error('[Zarko Studio Leave Room Error]', err);
    }
  }, [closePeerConnection, participantId, roomId]);

  // Build snapshot of WatchPartyDebugInfo (reactive to debugRevision & roomState)
  const buildDebugInfo = useCallback((): WatchPartyDebugInfo => {
    const serverNow = Date.now() + serverClockOffsetMsRef.current;
    const rawList = rawParticipantsRef.current;
    const activeList = roomState?.participants || [];

    const peers: PeerDebugInfo[] = Array.from(peersRef.current.values()).map((entry) => {
      const senders = entry.pc.getSenders();
      const localAudioTracks = senders.filter((s) => s.track?.kind === 'audio').length;
      const localVideoTracks = senders.filter((s) => s.track?.kind === 'video').length;

      const remoteAudioTracks: DebugRemoteTrackState[] = [];
      const remoteVideoTracks: DebugRemoteTrackState[] = [];
      const seenTrackIds = new Set<string>();

      for (const stream of [entry.remoteCamStream, entry.remoteCinemaStream]) {
        for (const track of stream.getTracks()) {
          if (seenTrackIds.has(track.id)) continue;
          seenTrackIds.add(track.id);
          const item: DebugRemoteTrackState = {
            id: track.id,
            kind: track.kind === 'audio' ? 'audio' : 'video',
            muted: track.muted,
            enabled: track.enabled,
            readyState: track.readyState,
          };
          if (item.kind === 'audio') {
            remoteAudioTracks.push(item);
          } else {
            remoteVideoTracks.push(item);
          }
        }
      }

      return {
        peerId: entry.peerId,
        displayName: entry.displayName,
        isOfferer: entry.isOfferer,
        connectionState: entry.pc.connectionState,
        iceConnectionState: entry.pc.iceConnectionState,
        iceGatheringState: entry.pc.iceGatheringState,
        signalingState: entry.pc.signalingState,
        localAudioTracks,
        localVideoTracks,
        remoteAudioTracks,
        remoteVideoTracks,
        selectedCandidatePairType: entry.selectedCandidatePairType,
      };
    });

    const firestoreParticipantsSummary = rawList.map((p) => {
      const ageSec =
        typeof p.lastSeen === 'number' && p.lastSeen > 0
          ? Math.max(0, Math.round((serverNow - p.lastSeen) / 1000))
          : null;
      const stale =
        p.id !== participantId && ageSec !== null && ageSec * 1000 > STALE_PARTICIPANT_MS;
      return {
        id: p.id,
        name: p.name,
        lastSeenAgeSec: ageSec,
        stale,
      };
    });

    return {
      selfPeerId: participantId,
      roomId,
      firestoreParticipantCount: rawList.length,
      activeParticipantCount: activeList.length,
      firestoreParticipantsSummary,
      iceConfig: iceConfigSummaryRef.current,
      peers,
      logs: [...debugLogsRef.current],
    };
  }, [participantId, roomId, roomState, debugRevision]);

  const debugInfo = buildDebugInfo();

  const me: Participant | undefined = roomState?.participants.find((p) => p.id === participantId);
  const isHost = Boolean(me?.isHost || roomState?.hostId === participantId);
  const canControl = Boolean(isHost || roomState?.guestsCanControl);

  return {
    socketId: participantId,
    connected: !joinError && Boolean(roomState),
    joinError,
    roomState,
    clockOffsetMs: 0,
    unreadCount,
    me,
    isHost,
    canControl,
    micOn,
    camOn,
    quality,
    mediaNotice,
    clearMediaNotice: () => setMediaNotice(null),
    localCamStream,
    localCinemaStream,
    remoteCamStreams,
    remoteCinemaStream,
    streamRevision,
    debugInfo,
    refreshDebugStats,
    toggleMic,
    toggleCam,
    setQuality,
    startScreenShare,
    startLocalFileBroadcast,
    stopCinemaStream,
    setMediaSource,
    emitPlaybackUpdate,
    emitPlaybackHeartbeat,
    toggleGuestControl,
    sendChatMessage,
    leaveRoom,
  };
}
