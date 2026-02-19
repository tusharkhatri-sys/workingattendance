
// --- SUPABASE CONFIG ---
// User provided credentials
const SUPABASE_URL = 'https://fcboocmdjgkwhcglcrij.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZjYm9vY21kamdrd2hjZ2xjcmlqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzE0NjkzNDQsImV4cCI6MjA4NzA0NTM0NH0.Fe5slBnb3EDcPvURqcLFN83RFcTiNhE2vmNjyqCyBAg';

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// --- GLOBAL STATE ---
let localState = {
    team: [], // List of {name, face_descriptor, id, sort_order}
    attendanceToday: {},
    rotation: {
        lastDutyIndex: -1,
        lastAssignedDate: null,
        currentDuty: null
    }
};

let faceMatcher = null;
let modelsLoaded = false;

// --- INITIALIZATION ---
async function init() {
    updateConnectionStatus('Connecting...');

    // 1. Load Face Models (Async)
    loadFaceModels();

    // 2. Fetch Initial Data
    try {
        await Promise.all([
            fetchTeam(),
            fetchSystemState(),
            fetchAttendance()
        ]);
        updateConnectionStatus('Online 🟢');
    } catch (err) {
        console.error(err);
        updateConnectionStatus('Offline 🔴');
    }

    // 3. UI Setup
    renderDate();
    refreshUI();
}

function updateConnectionStatus(msg) {
    document.getElementById('connection-status').innerText = msg;
}

// --- DATABASE FUNCTIONS ---

async function fetchTeam() {
    const { data, error } = await supabaseClient.from('team_members').select('*');
    if (error) { console.error('Error fetching team:', error); return; }
    localState.team = data || [];
    updateFaceMatcher();
}

async function fetchSystemState() {
    const { data, error } = await supabaseClient.from('system_state').select('*').eq('key', 'rotation_state').single();
    if (data) {
        localState.rotation = data.value;
    } else {
        // Initialize if empty
        const initial = { lastDutyIndex: -1, lastAssignedDate: null, currentDuty: null };
        await supabaseClient.from('system_state').insert([{ key: 'rotation_state', value: initial }]);
        localState.rotation = initial;
    }
}

async function fetchAttendance() {
    const today = getTodayString();
    const { data, error } = await supabaseClient.from('attendance_log').select('*').eq('date', today);
    localState.attendanceToday = {};
    if (data) {
        data.forEach(log => {
            localState.attendanceToday[log.role] = true;
        });
    }
}

async function saveRotationState() {
    await supabaseClient.from('system_state').upsert({ key: 'rotation_state', value: localState.rotation });
}

async function addMemberdb(name, descriptor) {
    const { error } = await supabaseClient.from('team_members').insert([{ name: name, face_descriptor: descriptor }]);
    if (error) { alert('Error: ' + error.message); }
    else {
        await fetchTeam(); // Refresh
        renderMemberList();
    }
}

async function removeMemberdb(name) {
    if (!confirm('Delete ' + name + '?')) return;
    await supabaseClient.from('team_members').delete().eq('name', name);
    await fetchTeam();
    renderMemberList();
}

// --- FACE API ---

async function loadFaceModels() {
    const MODEL_URL = 'https://justadudewhohacks.github.io/face-api.js/models';
    await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
    ]);
    modelsLoaded = true;
    console.log("Models Ready");
}

function updateFaceMatcher() {
    const labeledDescriptors = [];
    localState.team.forEach(member => {
        if (member.face_descriptor) {
            const descriptor = new Float32Array(member.face_descriptor);
            labeledDescriptors.push(new faceapi.LabeledFaceDescriptors(member.name, [descriptor]));
        }
    });

    if (labeledDescriptors.length > 0) {
        faceMatcher = new faceapi.FaceMatcher(labeledDescriptors, 0.6);
    }
}

// --- LOGIC (ROTATION) ---

function getTodayString() { return new Date().toISOString().split('T')[0]; }

function isHoliday(date) {
    const day = date.getDay();
    const d = date.getDate();
    if (day === 0) return "Sunday Holiday";
    if (day === 6 && d >= 8 && d <= 14) return "2nd Saturday";
    return false;
}

function getTodaysDuty() {
    // If team is small
    if (localState.team.length < 2) return { type: 'error', reason: "Need >2 Members" };

    const todayStr = getTodayString();
    const holiday = isHoliday(new Date());
    if (holiday) return { type: 'holiday', reason: holiday };

    // Check if we need to advance rotation
    if (localState.rotation.lastAssignedDate !== todayStr) {
        advanceRotation(todayStr);
    }

    // Safety check if members deleted
    const p1 = localState.rotation.currentDuty?.jhadu;
    const p2 = localState.rotation.currentDuty?.camper;

    // If stored duty refers to missing people, re-roll
    const names = localState.team.map(m => m.name);
    if (!names.includes(p1) || !names.includes(p2)) {
        advanceRotation(todayStr);
        return getTodaysDuty(); // recurse
    }

    return {
        type: 'working',
        jhadu: localState.rotation.currentDuty.jhadu,
        camper: localState.rotation.currentDuty.camper
    };
}

function advanceRotation(dateStr) {
    const names = localState.team.map(m => m.name);
    if (names.length < 2) return;

    let cursor = localState.rotation.lastDutyIndex;

    cursor = (cursor + 1) % names.length;
    let next1 = names[cursor];

    cursor = (cursor + 1) % names.length;
    let next2 = names[cursor];

    localState.rotation = {
        lastDutyIndex: cursor,
        lastAssignedDate: dateStr,
        currentDuty: { jhadu: next1, camper: next2 }
    };
    saveRotationState();
}

// --- UI HELPERS ---

function renderDate() {
    const options = { weekday: 'long', month: 'long', day: 'numeric' };
    document.getElementById('current-date').innerText = new Date().toLocaleDateString('hi-IN', options);
}

function refreshUI() {
    const status = getTodaysDuty();
    const ui = {
        header: document.getElementById('day-status'),
        list: document.getElementById('duty-list'),
        jhadu: document.getElementById('jhadu-person'),
        camper: document.getElementById('camper-person')
    };

    if (status.type === 'error') {
        ui.header.innerText = "Add Members in Admin";
        ui.header.style.color = 'var(--danger)';
        ui.list.classList.add('hidden');
    } else if (status.type === 'holiday') {
        ui.header.innerText = status.reason + " 🏖️";
        ui.header.style.color = 'var(--neon-purple)';
        ui.list.classList.add('hidden');
    } else {
        ui.header.innerText = "Today's Duty";
        ui.header.style.color = 'var(--neon-green)';
        ui.list.classList.remove('hidden');
        ui.jhadu.innerText = status.jhadu;
        ui.camper.innerText = status.camper;
        checkAttendanceUI();
    }
    renderBacklog();
}

function checkAttendanceUI() {
    if (localState.attendanceToday.jhadu) markVerified('jhadu');
    if (localState.attendanceToday.camper) markVerified('camper');
}

function markVerified(role) {
    const btn = document.querySelector(`button[onclick = "startScan('${role}')"]`);
    if (btn) {
        btn.replaceWith(createBadge());
    }
}
function createBadge() {
    const s = document.createElement('span');
    s.innerText = '✅ Verified';
    s.style.color = 'var(--neon-green)';
    s.style.fontWeight = 'bold';
    return s;
}

function renderBacklog() {
    const list = document.getElementById('backlog-list');
    list.innerHTML = '';
    const names = localState.team.map(m => m.name);
    if (names.length < 2) return;

    let date = new Date();
    let idx = localState.rotation.lastDutyIndex;

    for (let i = 0; i < 3; i++) {
        date.setDate(date.getDate() + 1);
        const dayStr = date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' });
        const h = isHoliday(date);

        const li = document.createElement('li');
        if (h) {
            li.innerHTML = `< strong > ${dayStr}</strong >: <span style='color:var(--danger)'>${h}</span>`;
        } else {
            let p1 = names[(idx + 1) % names.length];
            let p2 = names[(idx + 2) % names.length];
            li.innerHTML = `< strong > ${dayStr}</strong >: ${p1} & ${p2} `;
            idx = (idx + 2) % names.length;
        }
        list.appendChild(li);
    }
}

// --- ADMIN / FACE SCAN FLOW ---

let currentMode = 'IDLE';
let tempName = null;
let currentRole = null;
let stream = null;

function openAdminLogin() { document.getElementById('admin-login-modal').classList.remove('hidden'); }
function closeAdminLogin() { document.getElementById('admin-login-modal').classList.add('hidden'); }
function verifyAdminPassword() {
    if (document.getElementById('admin-password').value === '345001') {
        closeAdminLogin();
        openAdminDashboard();
    } else { alert('Wrong PIN'); }
}

function openAdminDashboard() {
    document.getElementById('admin-dashboard-modal').classList.remove('hidden');
    renderMemberList();
}
function closeAdminDashboard() { document.getElementById('admin-dashboard-modal').classList.add('hidden'); }

function renderMemberList() {
    const list = document.getElementById('admin-member-list');
    list.innerHTML = '';
    localState.team.forEach(m => {
        const li = document.createElement('li');
        li.className = 'member-row';
        li.innerHTML = `< strong > ${m.name}</strong > <span class="status-badge registered">Registered</span> 
                        <button style="margin-left:auto;color:red;background:none;" onclick="removeMemberdb('${m.name}')">×</button>`;
        list.appendChild(li);
    });
}

function addMember() {
    const input = document.getElementById('new-member-name');
    const name = input.value.trim();
    if (!name) return;

    // Check dupe
    if (localState.team.find(m => m.name === name)) { alert('Exists!'); return; }

    // Start Face Reg
    tempName = name;
    input.value = '';
    currentMode = 'REGISTER';
    document.getElementById('admin-dashboard-modal').classList.add('hidden');
    startCamera();
}

async function startScan(role) {
    if (!faceMatcher) { alert("No faces in DB!"); return; }
    currentRole = role;
    currentMode = 'SCAN_DUTY';
    startCamera();
}

async function startCamera() {
    const modal = document.getElementById('scanner-modal');
    document.getElementById('scanner-title').innerText = (currentMode === 'REGISTER') ? 'Registering Face...' : 'Identifying...';
    modal.classList.remove('hidden');

    // Check for Secure Context
    if (window.location.hostname !== 'localhost' && window.location.protocol !== 'https:') {
        alert("⚠️ Security Restriction:\nBrowsers block Camera access on HTTP (IP Address).\nYou must use 'localhost' or deploy to an HTTPS site (like Netlify/Vercel).");
        closeScanner();
        return;
    }

    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("Camera API not available (Insecure Context?)");
        }
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
        const video = document.getElementById('camera-feed');
        video.srcObject = stream;
    } catch (e) {
        alert("Camera Error: " + e.message + "\n\nTry using 'localhost' or HTTPS.");
        closeScanner();
    }
}

function closeScanner() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    document.getElementById('scanner-modal').classList.add('hidden');
    currentMode = 'IDLE';
    if (tempName) openAdminDashboard(); // Reopen if cancelled reg
}

async function captureFace() {
    const video = document.getElementById('camera-feed');
    if (!modelsLoaded) return alert("AI loading...");

    const detections = await faceapi.detectSingleFace(video).withFaceLandmarks().withFaceDescriptor();

    if (currentMode === 'REGISTER') {
        if (detections) {
            const descriptor = Array.from(detections.descriptor); // Convert to regular array
            await addMemberdb(tempName, descriptor);
            alert("Registered!");
            tempName = null;
            closeScanner();
            openAdminDashboard();
        } else { alert("No face detected"); }
    }
    else if (currentMode === 'SCAN_DUTY') {
        if (detections) {
            const match = faceMatcher.findBestMatch(detections.descriptor);
            if (match.label === 'unknown') {
                alert("Unknown Face ❌");
            } else {
                // Verify
                const duty = getTodaysDuty();
                const expected = (currentRole === 'jhadu') ? duty.jhadu : duty.camper;

                if (match.label === expected) {
                    await supabaseClient.from('attendance_log').insert([{
                        date: getTodayString(),
                        role: currentRole,
                        member_name: match.label
                    }]);
                    await fetchAttendance(); // Sync
                    refreshUI();
                    closeScanner();
                    alert("Attendance Verified ✅");
                } else {
                    alert(`You are ${match.label}. Need ${expected} !`);
                }
            }
        } else { alert("No face detected"); }
    }
}

window.onload = init;
