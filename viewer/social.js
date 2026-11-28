// People: a public profile (username), finding people, friend requests, messages between friends
// and voice / video calls. Needs the tables from supabase/social.sql.
//
// Messages arrive live (Supabase Realtime). Calls are peer to peer (WebRTC): the two browsers
// exchange their call setup through the "signals" table, then audio and video flow directly
// between them. Public STUN servers help them find each other; on some strict networks (some
// mobile carriers, company firewalls) a direct connection isn't possible without a relay (TURN)
// server, and the call can't connect.
import { sb } from "./auth.js";

const ICE = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
const RING_TIMEOUT = 45000;      // ms before an unanswered call gives up
const STALE = 60000;             // ignore call signals older than this (ms)
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
};

let me = null;                  // my profile { id, username, display_name }
let userId = null;
const people = new Map();       // id -> profile
let friendships = [];           // rows visible to me
const unread = new Map();       // friend id -> unread message count
let view = { tab: "chats", chat: null };
let chatMessages = [];          // messages in the open chat, oldest first

// ---------- start ----------
export async function initSocial(user) {
  if (!sb || !user) return;
  userId = user.id;
  for (const id of ["people", "v3-people"]) $(id).addEventListener("click", () => openPanel());
  $("social-close").addEventListener("click", closePanel);
  $("social-back").addEventListener("click", () => { view.chat = null; render(); });
  document.addEventListener("keydown", (e) => {   // Esc closes the panel (before the map uses it)
    if (e.key === "Escape" && !$("social").hidden) { e.stopImmediatePropagation(); if (view.chat) { view.chat = null; render(); } else closePanel(); }
  }, true);
  wireCallButtons();

  const { data, error } = await sb.from("profiles").select("*").eq("id", userId).maybeSingle();
  if (error) {
    // Most likely the database setup (supabase/social.sql) hasn't been run yet.
    console.warn("People unavailable (run supabase/social.sql once in the Supabase SQL editor):", error.message);
    return;
  }
  for (const id of ["people", "v3-people"]) $(id).hidden = false;   // shown once the setup is in place
  me = data;
  if (me) people.set(me.id, me);
  await refresh();
  listen();
}

function openPanel() { $("social").hidden = false; render(); refresh(); }
setInterval(() => { if (me) refresh(); }, 60000);
function closePanel() { $("social").hidden = true; view.chat = null; }

// ---------- data ----------
async function refresh() {
  if (!me) return updateBadge();
  const { data: rows } = await sb.from("friendships").select("*");
  friendships = rows || [];
  await loadPeople(friendships.flatMap((f) => [f.requester, f.addressee]));
  const { data: unreadRows } = await sb.from("messages").select("sender").eq("recipient", me.id).is("read_at", null);
  unread.clear();
  for (const r of unreadRows || []) unread.set(r.sender, (unread.get(r.sender) || 0) + 1);
  updateBadge();
  if (!$("social").hidden) render();
}

async function loadPeople(ids) {
  const missing = [...new Set(ids)].filter((id) => id && !people.has(id));
  if (!missing.length) return;
  const { data } = await sb.from("profiles").select("*").in("id", missing);
  for (const p of data || []) people.set(p.id, p);
}

const other = (f) => (f.requester === me.id ? f.addressee : f.requester);
const friends = () => friendships.filter((f) => f.status === "accepted").map(other);
const incoming = () => friendships.filter((f) => f.status === "pending" && f.addressee === me.id).map((f) => f.requester);
const outgoing = () => friendships.filter((f) => f.status === "pending" && f.requester === me.id).map((f) => f.addressee);
const relation = (id) => {
  const f = friendships.find((f) => other(f) === id);
  return !f ? "none" : f.status === "accepted" ? "friend" : f.requester === me.id ? "sent" : "received";
};
const nameOf = (id) => people.get(id)?.display_name || "Someone";

function updateBadge() {
  const n = [...unread.values()].reduce((a, b) => a + b, 0) + (me ? incoming().length : 0);
  for (const id of ["people-badge", "v3-people-badge"]) {
    $(id).textContent = n > 99 ? "99+" : String(n);
    $(id).hidden = !n;
  }
}

// ---------- notifications ----------
// While the page is in view: a small pop-up in the corner (click it to open). When it isn't (another
// tab, minimised): a system notification, if the person turned them on.
const canNotify = () => "Notification" in window && Notification.permission === "granted";
function notify(title, body, onOpen, tag) {
  if (document.hidden && canNotify()) {
    const n = new Notification(title, { body, tag });
    n.onclick = () => { window.focus(); n.close(); onOpen?.(); };
    return;
  }
  const t = el("div", { className: "toast", role: "status" }, el("b", { textContent: title }), el("span", { textContent: body }));
  t.onclick = () => { t.remove(); onOpen?.(); };
  $("toasts").append(t);
  while ($("toasts").children.length > 3) $("toasts").firstChild.remove();
  setTimeout(() => t.remove(), 6000);
}

// ---------- live updates ----------
function listen() {
  sb.channel(`people-${me.id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `recipient=eq.${me.id}` }, ({ new: m }) => onMessage(m))
    // Requests and acceptances involving me. (Removals aren't sent live: a deleted row can't be
    // filtered by who may see it, so it would reach everyone. They show on the next refresh.)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "friendships", filter: `addressee=eq.${me.id}` }, () => refresh())
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "friendships", filter: `requester=eq.${me.id}` }, () => refresh())
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "signals", filter: `recipient=eq.${me.id}` }, ({ new: s }) => onSignal(s))
    .subscribe();
}

async function onMessage(m) {
  await loadPeople([m.sender]);
  if (view.chat === m.sender && !$("social").hidden) {
    chatMessages.push(m);
    renderMessages();
    markRead(m.sender);
  } else {
    unread.set(m.sender, (unread.get(m.sender) || 0) + 1);
    updateBadge();
    if (!$("social").hidden) render();
    notify(nameOf(m.sender), m.body, () => { $("social").hidden = false; openChat(m.sender); }, `msg-${m.sender}`);
  }
}

async function markRead(friend) {
  unread.delete(friend);
  updateBadge();
  await sb.from("messages").update({ read_at: new Date().toISOString() })
    .eq("sender", friend).eq("recipient", me.id).is("read_at", null);
}

// ---------- panel ----------
function render() {
  const body = $("social-body");
  body.replaceChildren();
  $("social-back").hidden = !view.chat;
  $("social-calls").hidden = !view.chat;
  $("social-title").textContent = view.chat ? nameOf(view.chat) : "People";
  if (!me) return body.append(setupForm());
  if (view.chat) return renderChat(body);

  const tabs = el("div", { className: "s-tabs" });
  const tab = (key, label, count) => {
    const b = el("button", { type: "button", className: view.tab === key ? "on" : "", textContent: label });
    if (count) b.append(el("span", { className: "s-count", textContent: String(count) }));
    b.onclick = () => { view.tab = key; render(); };
    tabs.append(b);
  };
  tab("chats", "Friends");
  tab("requests", "Requests", incoming().length);
  tab("find", "Find people");
  body.append(tabs);
  if ("Notification" in window && Notification.permission === "default") {
    const ask = el("button", { type: "button", className: "s-notify", textContent: "Turn on notifications for messages and calls" });
    ask.onclick = async () => { await Notification.requestPermission(); render(); };
    body.append(ask);
  }

  if (view.tab === "chats") {
    const list = friends();
    if (!list.length) body.append(el("p", { className: "s-empty", textContent: "No friends yet. Find people to add them." }));
    for (const id of list.sort((a, b) => (unread.get(b) || 0) - (unread.get(a) || 0) || nameOf(a).localeCompare(nameOf(b)))) {
      const row = personRow(id);
      row.classList.add("s-click");
      row.onclick = () => openChat(id);
      if (unread.get(id)) row.append(el("span", { className: "s-count", textContent: String(unread.get(id)) }));
      body.append(row);
    }
  } else if (view.tab === "requests") {
    const inc = incoming(), out = outgoing();
    if (!inc.length && !out.length) body.append(el("p", { className: "s-empty", textContent: "No friend requests." }));
    for (const id of inc) {
      const row = personRow(id);
      row.append(button("Accept", () => accept(id), "primary"), button("Decline", () => unfriend(id)));
      body.append(row);
    }
    if (out.length) body.append(el("h4", { textContent: "Sent" }));
    for (const id of out) {
      const row = personRow(id);
      row.append(button("Cancel", () => unfriend(id)));
      body.append(row);
    }
  } else {
    const input = el("input", { type: "search", placeholder: "Search by name or username", className: "s-input", value: view.query || "" });
    const results = el("div");
    let timer = 0;
    input.oninput = () => { clearTimeout(timer); timer = setTimeout(() => search(input.value, results), 300); };
    body.append(input, results);
    setTimeout(() => input.focus(), 0);
    if (view.query) search(view.query, results);
  }
  body.append(el("p", { className: "s-me", textContent: `You are ${me.display_name} (@${me.username})` }));
}

function personRow(id) {
  const p = people.get(id) || {};
  return el("div", { className: "s-row" },
    el("span", { className: "s-avatar", textContent: (p.display_name || "?").slice(0, 1).toUpperCase() }),
    el("span", { className: "s-name" }, el("b", { textContent: p.display_name || "Someone" }), el("small", { textContent: p.username ? `@${p.username}` : "" })));
}

function button(label, onClick, kind = "") {
  const b = el("button", { type: "button", className: `s-btn ${kind}`, textContent: label });
  b.onclick = async (e) => { e.stopPropagation(); b.disabled = true; try { await onClick(); } finally { b.disabled = false; } };
  return b;
}

function setupForm() {
  const form = el("form", { className: "s-setup" });
  const name = el("input", { className: "s-input", placeholder: "Your name (shown to others)", maxLength: 40, required: true });
  const user = el("input", { className: "s-input", placeholder: "Username: 3–20 letters, numbers or _", maxLength: 20, required: true,
    pattern: "[a-z0-9_]{3,20}", autocapitalize: "none" });
  user.oninput = () => { user.value = user.value.toLowerCase().replace(/[^a-z0-9_]/g, ""); };
  const msg = el("p", { className: "s-error" });
  form.append(el("p", { textContent: "Choose how others find you. Only your name and username are visible to other signed-in users." }),
    name, user, el("button", { type: "submit", className: "s-btn primary", textContent: "Continue" }), msg);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const row = { id: userId, username: user.value, display_name: name.value.trim() };
    const { data, error } = await sb.from("profiles").insert(row).select().single();
    if (error) { msg.textContent = error.code === "23505" ? "That username is taken." : error.message; return; }
    me = data;
    people.set(me.id, me);
    await refresh();
    listen();
    render();
  };
  return form;
}

async function search(q, results) {
  view.query = q;
  const clean = q.replace(/[,()%*\\]/g, " ").trim();
  results.replaceChildren();
  if (clean.length < 2) return;
  const { data, error } = await sb.from("profiles").select("*")
    .or(`username.ilike.%${clean}%,display_name.ilike.%${clean}%`).neq("id", me.id).limit(20);
  if (error) return results.append(el("p", { className: "s-error", textContent: error.message }));
  if (!data.length) return results.append(el("p", { className: "s-empty", textContent: "No one found." }));
  for (const p of data) {
    people.set(p.id, p);
    const row = personRow(p.id), rel = relation(p.id);
    if (rel === "none") row.append(button("Add friend", async () => { await addFriend(p.id); search(q, results); }, "primary"));
    else if (rel === "received") row.append(button("Accept", async () => { await accept(p.id); search(q, results); }, "primary"));
    else row.append(el("small", { className: "s-note", textContent: rel === "friend" ? "Friends" : "Request sent" }));
    results.append(row);
  }
}

async function addFriend(id) {
  const { error } = await sb.from("friendships").insert({ requester: me.id, addressee: id });
  if (error && error.code !== "23505") alert(`Couldn't send the request: ${error.message}`);
  await refresh();
}
async function accept(id) {
  await sb.from("friendships").update({ status: "accepted" }).eq("requester", id).eq("addressee", me.id);
  await refresh();
}
async function unfriend(id) {
  await sb.from("friendships").delete()
    .or(`and(requester.eq.${me.id},addressee.eq.${id}),and(requester.eq.${id},addressee.eq.${me.id})`);
  await refresh();
}

// ---------- chat ----------
async function openChat(id) {
  view.chat = id;
  chatMessages = [];
  render();
  const { data } = await sb.from("messages").select("*")
    .or(`and(sender.eq.${me.id},recipient.eq.${id}),and(sender.eq.${id},recipient.eq.${me.id})`)
    .order("created_at", { ascending: false }).limit(200);
  if (view.chat !== id) return;
  chatMessages = (data || []).reverse();
  renderMessages();
  markRead(id);
}

function renderChat(body) {
  const list = el("div", { id: "s-messages" });
  const input = el("textarea", { className: "s-input", rows: 1, placeholder: "Message", maxLength: 4000 });
  const send = el("button", { type: "submit", className: "s-btn primary", textContent: "Send" });
  const form = el("form", { className: "s-compose" }, input, send);
  input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    const { data, error } = await sb.from("messages").insert({ recipient: view.chat, body: text }).select().single();
    if (error) { input.value = text; alert(`Couldn't send: ${error.message}`); return; }
    chatMessages.push(data);
    renderMessages();
  };
  const remove = el("button", { type: "button", className: "s-link", textContent: "Remove friend" });
  remove.onclick = async () => {
    if (!confirm(`Remove ${nameOf(view.chat)} from your friends?`)) return;
    await unfriend(view.chat);
    view.chat = null;
    render();
  };
  body.append(list, form, remove);
  renderMessages();
  setTimeout(() => input.focus(), 0);
}

function renderMessages() {
  const list = $("s-messages");
  if (!list) return;
  list.replaceChildren();
  let lastDay = "";
  for (const m of chatMessages) {
    const t = new Date(m.created_at), day = t.toLocaleDateString();
    if (day !== lastDay) { list.append(el("div", { className: "s-day", textContent: day })); lastDay = day; }
    list.append(el("div", { className: `s-msg ${m.sender === me.id ? "mine" : ""}` },
      el("span", { textContent: m.body }),
      el("time", { textContent: t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })));
  }
  if (!chatMessages.length) list.append(el("p", { className: "s-empty", textContent: "No messages yet. Say hello!" }));
  list.scrollTop = list.scrollHeight;
}

// ---------- calls ----------
let call = null;        // { id, peer, video, pc, local, state, pending: [], outgoing, offer, timer }

// The call card can be dragged anywhere by its top part (name and status), kept on screen.
function makeDraggable(box, handle) {
  let start = null;
  handle.addEventListener("pointerdown", (e) => {
    const r = box.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
    handle.setPointerCapture(e.pointerId);
    handle.style.cursor = "grabbing";
  });
  handle.addEventListener("pointermove", (e) => {
    if (!start) return;
    const r = box.getBoundingClientRect();
    const left = Math.min(innerWidth - r.width, Math.max(0, start.left + e.clientX - start.x));
    const top = Math.min(innerHeight - r.height, Math.max(0, start.top + e.clientY - start.y));
    Object.assign(box.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
  });
  const stop = () => { start = null; handle.style.cursor = ""; };
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
}

function wireCallButtons() {
  makeDraggable($("call"), $("call-info"));
  $("social-voice").onclick = () => startCall(view.chat, false);
  $("social-video").onclick = () => startCall(view.chat, true);
  $("call-hangup").onclick = () => endCall("Call ended", true);
  $("call-decline").onclick = () => { signal("decline"); endCall("Declined", false); };
  $("call-accept").onclick = () => acceptCall();
  $("call-mute").onclick = () => {
    const track = call?.local?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    $("call-mute").textContent = track.enabled ? "Mute" : "Unmute";
  };
  $("call-camera").onclick = () => {
    const track = call?.local?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    $("call-camera").textContent = track.enabled ? "Camera off" : "Camera on";
  };
}

async function signal(kind, payload = null, to = call?.peer, id = call?.id) {
  if (!to || !id) return;
  const { error } = await sb.from("signals").insert({ recipient: to, call_id: id, kind, payload });
  if (error) console.warn("Call signal failed:", error.message);
}

function newPeer() {
  const pc = new RTCPeerConnection({ iceServers: ICE });
  pc.onicecandidate = (e) => { if (e.candidate) signal("candidate", e.candidate.toJSON()); };
  pc.ontrack = (e) => {
    $("call-remote").srcObject = e.streams[0];
    $("call-remote").play?.().catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (!call || call.pc !== pc) return;
    if (pc.connectionState === "connected") {
      call.state = "connected";
      call.started = Date.now();
      clearTimeout(call.timer);
      showCall();
    } else if (pc.connectionState === "failed") {
      endCall("Couldn't connect (the network may be blocking direct calls)", true);
    }
  };
  return pc;
}

async function media(video) {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: "user" } : false });
  } catch (err) {
    alert(video ? "Couldn't use your camera and microphone. Check the browser's permission for this site."
      : "Couldn't use your microphone. Check the browser's permission for this site.");
    throw err;
  }
}

async function startCall(peer, video) {
  if (!peer || call) return;
  const id = crypto.randomUUID();
  call = { id, peer, video, state: "calling", outgoing: true, pending: [] };
  showCall();
  try {
    call.local = await media(video);
  } catch { call = null; return hideCall(); }
  if (!call || call.id !== id) return;
  call.pc = newPeer();
  for (const t of call.local.getTracks()) call.pc.addTrack(t, call.local);
  $("call-local").srcObject = video ? call.local : null;
  const offer = await call.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: video });
  await call.pc.setLocalDescription(offer);
  await signal("offer", { sdp: call.pc.localDescription, video });
  call.timer = setTimeout(() => { if (call?.id === id && call.state !== "connected") { signal("hangup"); endCall("No answer", false); } }, RING_TIMEOUT);
}

async function acceptCall() {
  if (!call || call.state !== "ringing") return;
  const id = call.id;
  call.state = "connecting";
  showCall();
  try {
    call.local = await media(call.video);
  } catch { signal("decline"); return endCall("Declined", false); }
  if (!call || call.id !== id) return;
  call.pc = newPeer();
  for (const t of call.local.getTracks()) call.pc.addTrack(t, call.local);
  $("call-local").srcObject = call.video ? call.local : null;
  await call.pc.setRemoteDescription(call.offer);
  for (const c of call.pending.splice(0)) await call.pc.addIceCandidate(c).catch(() => {});
  const answer = await call.pc.createAnswer();
  await call.pc.setLocalDescription(answer);
  await signal("answer", { sdp: call.pc.localDescription });
}

async function onSignal(s) {
  sb.from("signals").delete().eq("id", s.id).then(() => {});   // handled: clean up
  if (Date.now() - new Date(s.created_at).getTime() > STALE) return;
  const ours = call && call.id === s.call_id;
  if (s.kind === "offer") {
    if (call) { signal("busy", null, s.sender, s.call_id); return; }
    await loadPeople([s.sender]);
    call = { id: s.call_id, peer: s.sender, video: !!s.payload?.video, state: "ringing", outgoing: false, pending: [], offer: s.payload.sdp };
    showCall();
    if (document.hidden && canNotify()) notify(`Incoming ${call.video ? "video" : "voice"} call`, nameOf(s.sender), null, `call-${s.call_id}`);
    call.timer = setTimeout(() => { if (call?.id === s.call_id && call.state === "ringing") endCall("Missed call", false); }, RING_TIMEOUT);
  } else if (!ours) {
    return;
  } else if (s.kind === "answer") {
    call.state = "connecting";
    showCall();
    await call.pc.setRemoteDescription(s.payload.sdp);
    for (const c of call.pending.splice(0)) await call.pc.addIceCandidate(c).catch(() => {});
  } else if (s.kind === "candidate") {
    if (call.pc?.remoteDescription) await call.pc.addIceCandidate(s.payload).catch(() => {});
    else call.pending.push(s.payload);
  } else if (s.kind === "decline") {
    endCall("Declined", false);
  } else if (s.kind === "busy") {
    endCall(`${nameOf(call.peer)} is on another call`, false);
  } else if (s.kind === "hangup") {
    endCall(call.state === "ringing" ? "Missed call" : "Call ended", false);
  }
}

function endCall(reason, tellOther) {
  if (!call) return;
  if (tellOther) signal("hangup");
  clearTimeout(call.timer);
  clearInterval(call.clock);
  call.local?.getTracks().forEach((t) => t.stop());
  call.pc?.close();
  call = null;
  $("call-remote").srcObject = null;
  $("call-local").srcObject = null;
  $("call-status").textContent = reason;
  for (const id of ["call-accept", "call-decline", "call-hangup", "call-mute", "call-camera"]) $(id).hidden = true;
  setTimeout(() => { if (!call) hideCall(); }, 1800);
}

function showCall() {
  const box = $("call");
  box.hidden = false;
  // Video shows only once the call is under way; ringing is just a small notification.
  box.classList.toggle("video", !!call.video && call.state !== "ringing");
  $("call-name").textContent = nameOf(call.peer);
  $("call-avatar").textContent = nameOf(call.peer).slice(0, 1).toUpperCase();
  const ringing = call.state === "ringing";
  $("call-status").textContent = {
    calling: `${call.video ? "Video" : "Voice"} calling…`, ringing: `Incoming ${call.video ? "video" : "voice"} call`,
    connecting: "Connecting…", connected: "00:00" }[call.state];
  $("call-accept").hidden = $("call-decline").hidden = !ringing;
  $("call-hangup").hidden = ringing;
  $("call-mute").hidden = ringing;
  $("call-camera").hidden = ringing || !call.video;
  $("call-mute").textContent = "Mute";
  $("call-camera").textContent = "Camera off";
  if (call.state === "connected" && !call.clock) {
    call.clock = setInterval(() => {
      if (!call?.started) return;
      const s = Math.floor((Date.now() - call.started) / 1000);
      $("call-status").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    }, 1000);
  }
}
function hideCall() { $("call").hidden = true; }

// Hang up when the page closes, so the other side isn't left waiting.
addEventListener("pagehide", () => { if (call) endCall("Call ended", true); });
