import { io } from '/socket.io.js';

const FIREBASE = 'https://www.gstatic.com/firebasejs/13.5.1';
const { api, firebase, vapidKey } = self.settings;
const byId = (id) => document.getElementById(id);

let token = null;
let socket = null;
let messaging = null;
/** When each order changed last. Updates can arrive in the wrong order. */
const newest = new Map();
/** Survives a reload, or a logout after it couldn't remove the device. */
const device = {
  get: () => localStorage.getItem('deviceId'),
  set: (id) => localStorage.setItem('deviceId', id),
  forget: () => localStorage.removeItem('deviceId'),
};

const show = (text) => (byId('status').textContent = text);
// textContent, never innerHTML: text from a server must not become HTML.
function add(text) {
  const item = document.createElement('li');
  item.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  byId('events').prepend(item);
}

async function call(method, path, body) {
  const response = await fetch(api + path, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    const error = new Error(`${path} answered ${response.status}`);
    throw Object.assign(error, { status: response.status });
  }
  return response.status === 204 ? null : response.json();
}

/** Shows a problem instead of hiding it in the console. */
const safely = (work) => async (event) => {
  event.preventDefault();
  try {
    await work(event);
  } catch (error) {
    show(`Problem: ${error.message}`);
  }
};

function showLogin(isLoggedIn) {
  byId('login').hidden = isLoggedIn;
  byId('actions').hidden = !isLoggedIn;
}

/** Always works, also without a connection to the server. */
function endLogin(text) {
  token = null;
  socket?.close();
  socket = null;
  newest.clear();
  // The next person at this computer shouldn't read it.
  byId('events').replaceChildren();
  showLogin(false);
  show(text);
}

/** An update is only a hint and can get lost, so ask after each connect. */
async function loadOrders() {
  const { role } = await call('GET', '/me');
  if (role !== 'customer') return;
  const { items } = await call('GET', '/orders?limit=5');
  for (const { id, status } of items) add(`Now: order #${id} is ${status}`);
}

byId('login').addEventListener(
  'submit',
  safely(async ({ target }) => {
    const email = target.elements.email.value;
    const password = target.elements.password.value;
    ({ accessToken: token } = await call('POST', '/auth/token', {
      email,
      password,
    }));
    showLogin(true);
    socket = io(api, { transports: ['websocket'], auth: { token } });
    socket.on('connect', () => {
      show(`${email}: connected, waiting for updates`);
      loadOrders().catch(({ message }) => show(`Problem: ${message}`));
    });
    socket.on('connect_error', ({ message }) => {
      if (message === 'Unauthorized') endLogin('Log in again.');
      else show(`Not connected: ${message}`);
    });
    socket.on('order.changed', ({ orderId, status, changedAt }) => {
      // ISO times in UTC: comparing the text compares the time.
      if (changedAt <= (newest.get(orderId) ?? '')) return;
      newest.set(orderId, changedAt);
      add(`Live update: order #${orderId} is ${status}`);
    });
    socket.on('disconnect', (reason) => {
      if (reason !== 'io server disconnect') return;
      endLogin('Your 15 minutes are over. Log in again.');
    });
    // This browser may still belong to the person before. Take it over.
    if (Notification.permission === 'granted' && vapidKey) await turnOnPush();
  }),
);

async function turnOnPush() {
  if (!vapidKey) throw new Error('fill in FIREBASE_WEB_... in .env first');
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('the browser may not show notifications');
  }
  const { register } = await loadFirebase();
  await register(messaging, { vapidKey });
}

async function loadFirebase() {
  const { initializeApp } = await import(`${FIREBASE}/firebase-app.js`);
  const library = await import(`${FIREBASE}/firebase-messaging.js`);
  if (!messaging) {
    messaging = library.getMessaging(initializeApp(firebase));
    // Comes after each register(), and when Firebase changes the address.
    library.onRegistered(messaging, async (installationId) => {
      if (!token) return;
      try {
        const { id } = await call('POST', '/me/devices', {
          token: installationId,
        });
        device.set(id);
        add(`Push is on. This browser is device ${id}`);
      } catch (error) {
        show(`Problem: ${error.message}`);
      }
    });
    // While the page is open, Firebase shows nothing by itself.
    library.onMessage(messaging, ({ notification }) =>
      add(`Push: ${notification.title}. ${notification.body}`),
    );
  }
  return library;
}

byId('push').addEventListener('click', safely(turnOnPush));

byId('logout').addEventListener(
  'click',
  safely(async () => {
    // First the device: after the logout we may not do it any more.
    let text = 'Not logged in.';
    try {
      if (device.get()) await call('DELETE', `/me/devices/${device.get()}`);
      device.forget();
    } catch ({ status }) {
      // 404: it already belongs to somebody else, for example in another tab.
      if (status === 404) device.forget();
      else text += ' This browser may still get pushes until the next login.';
    }
    endLogin(text);
  }),
);
