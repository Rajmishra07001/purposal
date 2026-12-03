
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

const DATA = path.join(__dirname, "dylm-data");
const UPLOADS = path.join(DATA, "uploads");
const DB = path.join(DATA, "sessions.json");

fs.mkdirSync(UPLOADS, { recursive: true });

let sessions = {};
try {
  sessions = JSON.parse(fs.readFileSync(DB, "utf8"));
} catch {}

function save() {
  fs.writeFileSync(DB, JSON.stringify(sessions, null, 2));
}

function makeCode() {
  let code;
  do {
    code = String(1000000 + Math.floor(Math.random() * 9000000));
  } while (sessions[code] && sessions[code].active);
  return code;
}

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS),
  filename: (_, file, cb) => {
    cb(null, crypto.randomBytes(16).toString("hex") + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    cb(null, /^(image|video|audio)\//.test(file.mimetype));
  }
});

app.use("/uploads", express.static(UPLOADS));

app.get("/", (_, res) => res.type("html").send(HTML));

app.post("/api/create", express.json(), (req, res) => {
  const owner = String(req.body.identity || "");
  if (!owner) return res.status(400).json({ error: "Identity missing." });

  const code = makeCode();

  sessions[code] = {
    owner,
    active: true,
    users: [owner],
    messages: [],
    createdAt: Date.now()
  };

  save();
  res.json({ code });
});

app.post("/api/join", express.json(), (req, res) => {
  const code = String(req.body.code || "").trim();
  const identity = String(req.body.identity || "");
  const room = sessions[code];

  if (!/^\d{7}$/.test(code) || !room || !room.active) {
    return res.status(404).json({ error: "Invalid code or session ended." });
  }

  if (room.owner === identity) {
    return res.status(403).json({ error: "You cannot join your own session." });
  }

  if (room.users.length >= 2 && !room.users.includes(identity)) {
    return res.status(409).json({ error: "This room is already full." });
  }

  if (!room.users.includes(identity)) room.users.push(identity);

  save();
  res.json({ messages: room.messages });
});

app.post("/api/upload", upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Upload failed." });

  res.json({
    url: "/uploads/" + req.file.filename,
    name: req.file.originalname,
    mime: req.file.mimetype
  });
});

app.post("/api/end", express.json(), (req, res) => {
  const code = String(req.body.code || "");
  const identity = String(req.body.identity || "");
  const room = sessions[code];

  if (!room || room.owner !== identity) {
    return res.status(403).json({ error: "Only the creator can end this session." });
  }

  room.active = false;
  save();
  io.to(code).emit("session-ended");
  res.json({ ok: true });
});

io.on("connection", socket => {
  socket.on("join-room", ({ code, identity }) => {
    const room = sessions[String(code)];

    if (!room || !room.active || !room.users.includes(String(identity))) return;

    socket.join(String(code));
    socket.data.code = String(code);
    socket.data.identity = String(identity);

    socket.emit("history", room.messages);
    socket.to(String(code)).emit("presence", true);
  });

  socket.on("chat-message", text => {
    const code = socket.data.code;
    const room = sessions[code];

    if (!room || !room.active || typeof text !== "string") return;

    const message = {
      id: crypto.randomUUID(),
      sender: socket.data.identity,
      text: text.slice(0, 5000),
      kind: "text",
      time: Date.now()
    };

    room.messages.push(message);
    if (room.messages.length > 300) room.messages.shift();

    save();
    io.to(code).emit("message", message);
  });

  socket.on("media-message", data => {
    const code = socket.data.code;
    const room = sessions[code];

    if (!room || !room.active || !data || !data.url) return;

    const message = {
      id: crypto.randomUUID(),
      sender: socket.data.identity,
      text: data.name || "Media",
      url: data.url,
      mime: data.mime || "",
      mode: data.mode === "once" ? "once" : "multiple",
      kind: "media",
      time: Date.now()
    };

    room.messages.push(message);
    if (room.messages.length > 300) room.messages.shift();

    save();
    io.to(code).emit("message", message);
  });

  socket.on("media-viewed", id => {
    const room = sessions[socket.data.code];
    if (!room) return;

    const message = room.messages.find(m => m.id === id && m.kind === "media");

    if (message && message.mode === "once") {
      message.viewedBy = message.viewedBy || [];

      if (!message.viewedBy.includes(socket.data.identity)) {
        message.viewedBy.push(socket.data.identity);
      }

      save();
      io.to(socket.data.code).emit("media-view-update", {
        id,
        viewedBy: message.viewedBy
      });
    }
  });

  socket.on("disconnect", () => {
    if (socket.data.code) {
      socket.to(socket.data.code).emit("presence", false);
    }
  });
});

app.use((err, req, res, next) => {
  res.status(400).json({ error: err.message || "Request failed." });
});

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>For You 💞</title>
<script src="/socket.io/socket.io.js"></script>
<style>
*{box-sizing:border-box}
body{
 margin:0;min-height:100vh;
 background:linear-gradient(135deg,#ff9a9e,#fecfef);
 font-family:'Segoe UI',Tahoma,sans-serif;
 display:flex;justify-content:center;align-items:center;
 color:#880e4f;padding:15px
}
.panel{
 width:min(760px,100%);height:min(850px,95vh);
 background:#fff;border-radius:24px;
 overflow:hidden;box-shadow:0 10px 40px #a52b5b30;
 display:flex;flex-direction:column
}
header{
 background:linear-gradient(120deg,#ff5b9b,#ed367b);
 color:white;padding:17px 22px;
 display:flex;justify-content:space-between;align-items:center
}
header h2{margin:0;font-size:21px}
header small{color:#fff}
.screen{flex:1;overflow:auto;padding:22px;text-align:center}
h1{color:#d63384;font-size:2.3rem;margin:10px}
h2{color:#880e4f}
.input-group{display:flex;flex-direction:column;gap:12px;width:min(280px,100%);margin:20px auto}
input,select,button{font:inherit}
input[type=text],input[type=date]{
 padding:13px 15px;border:1px solid #f5bfd5;
 border-radius:25px;text-align:center;outline:none;width:100%
}
button{
 border:0;border-radius:50px;padding:12px 25px;
 margin:7px;background:#ff4f91;color:white;
 font-weight:bold;cursor:pointer;box-shadow:0 4px 12px #0002
}
button:hover{transform:scale(1.04)}
#yesBtn{background:#28a745}
#noBtn{background:#dc3545}
.hidden{display:none!important}
#loveMessage{display:none;animation:popIn .5s}
@keyframes popIn{from{transform:scale(.5);opacity:0}to{transform:scale(1);opacity:1}}
.code{font-size:32px;letter-spacing:6px;font-weight:bold;color:#d63384;margin:15px}
.notice{color:#d63384;font-size:14px;min-height:22px;margin:12px}
#chatScreen{display:none;flex-direction:column;text-align:left;padding:0;min-height:0}
#messages{flex:1;overflow:auto;padding:18px;background:#fff8fb}
.bubble{max-width:82%;padding:12px 14px;border-radius:17px;margin:9px 0;background:#ffe6ef;overflow-wrap:anywhere}
.mine{margin-left:auto;background:#ff5b9b;color:white}
.theirs{margin-right:auto;background:#ffe6ef}
.bubble img,.bubble video{display:block;max-width:100%;max-height:280px;border-radius:12px;margin-top:8px}
.bubble audio{max-width:100%;margin-top:8px}
.time{font-size:10px;opacity:.7;margin-top:5px}
.composer{padding:12px;border-top:1px solid #f8dce7;display:flex;gap:8px;flex-wrap:wrap}
.composer input{flex:1;min-width:100px;margin:0}
.tools{display:flex;align-items:center;gap:5px;width:100%;justify-content:space-between;flex-wrap:wrap}
.tools select{border:1px solid #f3c4d6;border-radius:20px;padding:8px;color:#880e4f}
.status{padding:7px 15px;font-size:12px;color:#987f8d}
@media(max-width:520px){
 body{padding:0}.panel{height:100vh;border-radius:0}
 .composer{gap:5px}.tools button{padding:10px}
}
</style>
</head>
<body>
<div class="panel">

<header>
 <div><h2>For You 💞</h2><small>Our little private space</small></div>
 <small id="status">Welcome</small>
</header>

<section class="screen" id="welcome">
 <div id="mainContent">
  <div style="font-size:45px">💞</div>
  <h1>Hi Sweetheart 💞</h1>
  <h2>DO YOU LIKE ME 💞</h2>

  <div class="input-group">
   <input type="text" id="userName" placeholder="Enter Your Name 💖">
   <input type="date" id="userDob" title="Date of Birth">
  </div>

  <button id="yesBtn">YES</button>
  <button id="noBtn">NO</button>
 </div>

 <div id="loveMessage">
  <h1 id="finalHeading">I Like You Too 💖</h1>
  <h2 id="finalSubtext">🥰💞</h2>
  <p>Now create a private chat or join with a code.</p>

  <button id="createBtn">CREATE PRIVATE CHAT</button>

  <div style="margin:15px">— OR —</div>

  <input id="codeInput" type="text" maxlength="7"
   inputmode="numeric" placeholder="Enter 7-digit code">

  <button id="joinBtn">JOIN CHAT 💗</button>

  <div id="created" class="hidden">
   <p>Share this code with the other person:</p>
   <div class="code" id="roomCode"></div>
   <button id="copyBtn">COPY CODE</button>
   <button id="openBtn">OPEN MY CHAT</button>
  </div>

  <div class="notice" id="notice"></div>
 </div>
</section>

<section class="screen" id="chatScreen">
 <div id="messages"></div>
 <div class="status" id="presence">Private chat</div>

 <div class="composer">
  <input type="text" id="messageInput" placeholder="Write something sweet...">
  <button id="sendBtn">SEND</button>

  <div class="tools">
   <label>
    <input type="file" id="fileInput" accept="image/*,video/*,audio/*" hidden>
    <button type="button" id="mediaBtn">＋ Media</button>
   </label>

   <select id="viewMode">
    <option value="once">One-time view</option>
    <option value="multiple">Multiple views</option>
   </select>

   <button id="endBtn" style="background:#dc3545">End Chat</button>
  </div>
 </div>
</section>

</div>

<script>
const $=id=>document.getElementById(id);

let identity=localStorage.getItem("dylm_identity");
if(!identity){
 identity=crypto.randomUUID();
 localStorage.setItem("dylm_identity",identity);
}

let userName="";
let userDob="";
let activeCode="";
let owner=false;
let socket=null;
const viewed=new Set();

function showNotice(message){
 $("notice").textContent=message;
}

$("yesBtn").onclick=()=>{
 userName=$("userName").value.trim();
 userDob=$("userDob").value;

 if(!userName){
  alert("Please enter your name first 💗");
  return;
 }

 $("finalHeading").textContent="I Like You Too, "+userName+" 💖";
 $("finalSubtext").textContent=userDob?
  "Special Date: "+userDob+" 🥰💞":"🥰💞";

 $("mainContent").classList.add("hidden");
 $("loveMessage").style.display="block";
};

$("noBtn").onclick=()=>{
 const b=$("noBtn");
 const maxX=Math.max(0,window.innerWidth-b.offsetWidth-20);
 const maxY=Math.max(0,window.innerHeight-b.offsetHeight-20);

 b.style.position="fixed";
 b.style.left=Math.floor(Math.random()*maxX)+"px";
 b.style.top=Math.floor(Math.random()*maxY)+"px";
};

async function api(url,data){
 const response=await fetch(url,{
  method:"POST",
  headers:{"Content-Type":"application/json"},
  body:JSON.stringify(data)
 });

 const result=await response.json();
 if(!response.ok)throw Error(result.error||"Request failed");
 return result;
}

$("createBtn").onclick=async()=>{
 try{
  const result=await api("/api/create",{identity});
  activeCode=result.code;
  owner=true;

  $("roomCode").textContent=activeCode;
  $("created").classList.remove("hidden");
  showNotice("Your private room is ready. Share the code.");
 }catch(error){
  showNotice(error.message);
 }
};

$("copyBtn").onclick=()=>{
 navigator.clipboard.writeText(activeCode)
 .then(()=>$("copyBtn").textContent="COPIED ✓")
 .catch(()=>showNotice("Please copy the code manually."));
};

$("openBtn").onclick=()=>{
 openChat();
};

$("joinBtn").onclick=async()=>{
 try{
  const code=$("codeInput").value.trim();

  if(!/^\\d{7}$/.test(code)){
   throw Error("Enter a valid 7-digit code.");
  }

  const result=await api("/api/join",{code,identity});
  activeCode=code;
  owner=false;
  openChat(result.messages);
 }catch(error){
  showNotice(error.message);
 }
};

function openChat(history=[]){
 $("welcome").classList.add("hidden");
 $("chatScreen").style.display="flex";
 $("status").textContent="Connected 💗";

 socket=io();

 socket.on("connect",()=>{
  socket.emit("join-room",{code:activeCode,identity});
 });

 socket.on("history",list=>{
  if(!$("messages").children.length){
   list.forEach(renderMessage);
  }
 });

 socket.on("message",renderMessage);

 socket.on("presence",online=>{
  $("presence").textContent=online?
   "The other person is online 💗":
   "The other person is offline";
 });

 socket.on("session-ended",()=>{
  alert("This session has ended.");
  location.reload();
 });

 socket.on("media-view-update",data=>{
  if(data.viewedBy.includes(identity)){
   viewed.add(data.id);
  }
 });

 history.forEach(renderMessage);
}

function renderMessage(message){
 if($("messages").querySelector('[data-id="'+message.id+'"]'))return;

 const box=document.createElement("div");
 box.className="bubble "+(message.sender===identity?"mine":"theirs");
 box.dataset.id=message.id;

 if(message.kind==="text"){
  const text=document.createElement("div");
  text.textContent=message.text;
  box.append(text);
 }else{
  const label=document.createElement("div");
  label.textContent=message.text;
  box.append(label);

  const media=document.createElement("div");

  if(message.mode==="once" && message.sender!==identity){
   if(viewed.has(message.id)){
    media.textContent="This media has already been viewed.";
   }else{
    const button=document.createElement("button");
    button.textContent="VIEW ONCE";

    button.onclick=()=>{
     if(viewed.has(message.id))return;

     button.disabled=true;
     socket.emit("media-viewed",message.id);

     const element=makeMedia(message);
     media.replaceChildren(element);
     viewed.add(message.id);

     setTimeout(()=>{
      media.textContent="This media has disappeared.";
      element.remove();
     },10000);
    };

    media.append(button);
   }
  }else if(message.mode==="once"){
   media.textContent="One-time media sent.";
  }else{
   media.append(makeMedia(message));
  }

  box.append(media);
 }

 const time=document.createElement("div");
 time.className="time";
 time.textContent=new Date(message.time).toLocaleTimeString();
 box.append(time);

 $("messages").append(box);
 $("messages").scrollTop=$("messages").scrollHeight;
}

function makeMedia(message){
 let element;

 if(message.mime.startsWith("image/")){
  element=document.createElement("img");
  element.src=message.url;
 }else if(message.mime.startsWith("video/")){
  element=document.createElement("video");
  element.src=message.url;
  element.controls=true;
 }else{
  element=document.createElement("audio");
  element.src=message.url;
  element.controls=true;
 }

 return element;
}

function sendMessage(){
 const text=$("messageInput").value.trim();
 if(!text||!socket)return;

 socket.emit("chat-message",text);
 $("messageInput").value="";
}

$("sendBtn").onclick=sendMessage;

$("messageInput").onkeydown=event=>{
 if(event.key==="Enter")sendMessage();
};

$("mediaBtn").onclick=()=>{
 $("fileInput").click();
};

$("fileInput").onchange=async()=>{
 const file=$("fileInput").files[0];
 if(!file)return;

 if(file.size>50*1024*1024){
  alert("Maximum file size is 50 MB.");
  return;
 }

 const form=new FormData();
 form.append("file",file);

 try{
  const response=await fetch("/api/upload",{
   method:"POST",
   body:form
  });

  const result=await response.json();
  if(!response.ok)throw Error(result.error);

  socket.emit("media-message",{
   url:result.url,
   name:result.name,
   mime:result.mime,
   mode:$("viewMode").value
  });
 }catch(error){
  alert(error.message);
 }

 $("fileInput").value="";
};

$("endBtn").onclick=async()=>{
 if(!owner){
  alert("Only the person who created the room can end it.");
  return;
 }

 if(!confirm("Are you sure you want to end this chat?"))return;

 try{
  await api("/api/end",{code:activeCode,identity});
  location.reload();
 }catch(error){
  alert(error.message);
 }
};
</script>
</body>
</html>`;

server.listen(PORT, () => {
  console.log("Do You Like Me running at http://localhost:" + PORT);
});
