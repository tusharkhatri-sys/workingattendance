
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
    const maxOrder = localState.team.reduce((max, m) => (m.sort_order > max ? m.sort_order : max), 0);
    const { error } = await supabaseClient.from('team_members').insert([{
        name: name,
        face_descriptor: descriptor,
        sort_order: maxOrder + 1
    }]);

    if (error) { alert('Error: ' + error.message); }
    else {
        await fetchTeam();
        renderMemberList();
    }
}

async function removeMemberdb(name) {
    if (!confirm('Delete ' + name + '?')) return;
    await supabaseClient.from('team_members').delete().eq('name', name);
    await fetchTeam();
    renderMemberList();
}

// --- REORDERING LOGIC ---
async function moveMember(index, direction) {
    if (direction === -1 && index === 0) return;
    if (direction === 1 && index === localState.team.length - 1) return;

    // 1. Swap in local array
    const itemA = localState.team[index];
    const itemB = localState.team[index + direction];

    // Swap elements
    localState.team[index] = itemB;
    localState.team[index + direction] = itemA;

    // Optimistic UI update
    renderMemberList();

    // 2. Update ALL sort_orders to match new array order
    const updates = localState.team.map((member, i) => {
        return supabaseClient
            .from('team_members')
            .update({ sort_order: i })
            .eq('id', member.id);
    });

    try {
        await Promise.all(updates);
        // 3. Refresh from DB to be sure
        await fetchTeam();
    } catch (err) {
        alert("Reorder failed: " + err.message);
        await fetchTeam(); // Revert UI on error
        renderMemberList();
    }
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

    // Show Next 7 Days (1 Week Forecast)
    for (let i = 0; i < 7; i++) {
        date.setDate(date.getDate() + 1);
        const dayStr = date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' });
        const h = isHoliday(date);

        const li = document.createElement('li');
        if (h) {
            li.innerHTML = `<strong>${dayStr}</strong>: <span style='color:var(--danger)'>${h}</span>`;
        } else {
            let p1 = names[(idx + 1) % names.length];
            let p2 = names[(idx + 2) % names.length];
            li.innerHTML = `<strong>${dayStr}</strong>: ${p1} & ${p2}`;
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
let detectedCounter = 0;
let scanInterval = null;
let isAutoCapturing = false;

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


// --- SLOT SYSTEM LOGIC ---
let targetSlotIndex = -1;

function renderMemberList() {
    const list = document.getElementById('admin-member-list');
    list.innerHTML = '';
    list.className = 'pair-grid';

    // 5 Pairs = 10 Slots
    for (let p = 0; p < 5; p++) { // Pairs 1 to 5
        const pairContainer = document.createElement('div');
        pairContainer.className = 'pair-container';

        const label = document.createElement('div');
        label.className = 'pair-label';
        label.innerText = `Pair ${p + 1}`;
        pairContainer.appendChild(label);

        const slotsRow = document.createElement('div');
        slotsRow.className = 'slots-row';

        // Slot A and Slot B
        [0, 1].forEach(offset => {
            const slotIndex = (p * 2) + offset;
            const member = localState.team.find(m => m.sort_order === slotIndex);

            const slotCard = document.createElement('div');

            if (member) {
                // FILLED
                slotCard.className = 'slot-card slot-filled';
                slotCard.innerHTML = `
                    <div class="slot-name">${member.name}</div>
                    <button class="btn-remove-slot" onclick="removeMemberdb('${member.name}')">Remove</button>
                `;
            } else {
                // EMPTY
                slotCard.className = 'slot-card slot-empty';
                slotCard.onclick = () => startAddMember(slotIndex);
                slotCard.innerHTML = `
                    <div class="btn-add-slot">+</div>
                    <div style="font-size:0.7rem">Add Member</div>
                `;
            }
            slotsRow.appendChild(slotCard);
        });

        pairContainer.appendChild(slotsRow);
        list.appendChild(pairContainer);
    }
}

function startAddMember(slotIndex) {
    targetSlotIndex = slotIndex;
    // Show Name Input Modal or just reuse existing flow?
    // Let's modify the flow: 
    // 1. Hide Admin Dashboard
    // 2. Show a small "Enter Name" prompt -> Then Camera
    // Reuse existing input but make it cleaner? 
    // We can just focus the existing input? No, user needs to click "+".
    // Let's prompt directly.

    document.getElementById('admin-dashboard-modal').classList.add('hidden');

    // We need a way to get name. Let's show a custom prompt modal or simple prompt() for speed?
    // Simple prompt is fastest for Farmer UI.
    // Or we show a new mini-modal. Let's use the existing input method but reprogram it.

    // Better: Show the "Name Input" modal we removed? 
    // Or just use the input field inside dashboard? 
    // Only logic: Click Slot -> Show specific "Enter Name for Pair X" modal.
    // For now, let's use a browser prompt to keep it simple and robust, or re-purpose the dashboard input?
    // Actually, let's use a nice localized overlay.

    openNameInputModal(slotIndex);
}

// Quick Name Input Modal (we'll inject this HTML dynamically if needed or assume it exists)
// Actually, let's just use the existing "Add Member" flow but triggered by slot.
// We can manipulate the dashboard to show "Adding to Slot X".
// But dashboard is currently full screen.
// Let's use `prompt` for MVP reliability as requested "fast".
// User said "me pair banau", so prompt is easy.
// "Enter Name for Pair"

function openNameInputModal(slotIndex) {
    const name = prompt("Enter Name for this member:");
    if (name && name.trim() !== "") {
        if (localState.team.find(m => m.name === name)) { alert('Exists!'); return; }
        tempName = name;
        currentMode = 'REGISTER';
        startCamera();
    } else {
        openAdminDashboard(); // Cancelled
    }
}

async function addMemberdb(name, descriptor) {
    // Insert with specific sort_order
    const { error } = await supabaseClient.from('team_members').insert([{
        name: name,
        face_descriptor: descriptor,
        sort_order: targetSlotIndex
    }]);

    if (error) { alert('Error: ' + error.message); }
    else {
        await fetchTeam();
        renderMemberList();
    }
}

async function removeMemberdb(name) {
    if (!confirm('Remove ' + name + ' from pair?')) return;
    await supabaseClient.from('team_members').delete().eq('name', name);
    await fetchTeam();
    renderMemberList();
}

// (Deprecate old addMember/moveMember functions)
function addMember() { }
async function moveMember() { }


async function startScan(role) {
    if (!faceMatcher) { alert("No faces in DB!"); return; }
    currentRole = role;
    currentMode = 'SCAN_DUTY';
    startCamera();
}

function updateStatusText(text, color = 'var(--neon-blue)') {
    const el = document.getElementById('scanner-status');
    el.innerText = text;
    el.style.color = color;
}

async function startCamera() {
    const modal = document.getElementById('scanner-modal');
    document.getElementById('scanner-title').innerText = (currentMode === 'REGISTER') ? 'Registering Face...' : 'Identifying...';
    modal.classList.remove('hidden');

    isAutoCapturing = false;
    detectedCounter = 0;
    updateStatusText("Initializing Camera...", "white");

    if (window.location.hostname !== 'localhost' && window.location.protocol !== 'https:') {
        updateStatusText("⚠️ Secure Context Required: Use HTTPS.", "var(--danger)");
        return;
    }

    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("Camera API not available (Insecure Context?)");
        }
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
        const video = document.getElementById('camera-feed');
        video.srcObject = stream;

        updateStatusText("Looking for Face...", "var(--text-muted)");
        startAutoScanLoop(video);

    } catch (e) {
        updateStatusText("Camera Error: " + e.message, "var(--danger)");
    }
}

function startAutoScanLoop(video) {
    if (scanInterval) clearInterval(scanInterval);

    const wrapper = document.querySelector('.camera-wrapper');
    wrapper.classList.remove('scan-verified');
    wrapper.classList.add('scan-searching');

    scanInterval = setInterval(async () => {
        if (!modelsLoaded || isAutoCapturing || video.paused || video.ended) return;

        const detection = await faceapi.detectSingleFace(video).withFaceLandmarks().withFaceDescriptor();

        if (detection) {
            // Face Found -> Turn Green
            wrapper.classList.remove('scan-searching');
            wrapper.classList.add('scan-verified');

            detectedCounter++;
            updateStatusText(`Hold Still... ${Math.min(detectedCounter, 5)}/5`, "var(--neon-green)");

            // If stable for ~1 second (5 checks * 200ms)
            if (detectedCounter > 4) {
                isAutoCapturing = true;
                clearInterval(scanInterval);
                updateStatusText("Processing...", "white");
                await processCapture(detection);
            }
        } else {
            // No Face -> Turn Red
            wrapper.classList.add('scan-searching');
            wrapper.classList.remove('scan-verified');
            detectedCounter = 0;
            updateStatusText("Looking for Face...", "var(--text-muted)");
        }

    }, 200);
}

function closeScanner() {
    if (scanInterval) clearInterval(scanInterval);
    if (stream) stream.getTracks().forEach(t => t.stop());
    document.getElementById('scanner-modal').classList.add('hidden');
    currentMode = 'IDLE';
    if (tempName) openAdminDashboard(); // Reopen if cancelled reg
}

async function processCapture(detection) {
    if (currentMode === 'REGISTER') {
        const descriptor = Array.from(detection.descriptor);
        await addMemberdb(tempName, descriptor);

        updateStatusText("Registered Successfully! 🎉", "var(--neon-green)");
        setTimeout(() => {
            tempName = null;
            closeScanner();
            openAdminDashboard();
        }, 1500);
    }
    else if (currentMode === 'SCAN_DUTY') {
        const match = faceMatcher.findBestMatch(detection.descriptor);
        if (match.label === 'unknown') {
            updateStatusText("Unknown Face ❌", "var(--danger)");
            setTimeout(closeScanner, 2000);
        } else {
            const duty = getTodaysDuty();
            const expected = (currentRole === 'jhadu') ? duty.jhadu : duty.camper;

            if (match.label === expected) {
                await supabaseClient.from('attendance_log').insert([{
                    date: getTodayString(),
                    role: currentRole,
                    member_name: match.label
                }]);
                await fetchAttendance();
                refreshUI();
                updateStatusText("Attendance Verified ✅", "var(--neon-green)");
                setTimeout(closeScanner, 1500);
            } else {
                updateStatusText(`Wrong Person! You are ${match.label}`, "var(--neon-purple)");
                setTimeout(closeScanner, 3000);
            }
        }
    }
}

window.onload = init;
