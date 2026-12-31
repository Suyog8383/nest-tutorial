import { io } from '/socket.io.js';

const FIREBASE = 'https://www.gstatic.com/firebasejs/13.5.1';
const { api, firebase, vapidKey } = self.settings;
const byId = (id) => document.getElementById(id);

let token = null;
let socket = null;
let deviceId = null;
let messaging = null;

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
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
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
    socket.on('connect', () =>
      show(`${email}: connected, waiting for updates`),
    );
    socket.on('connect_error', ({ message }) =>
      show(`Not connected: ${message}`),
    );
    socket.on('order.changed', ({ orderId, status }) =>
      add(`Live update: order #${orderId} is ${status}`),
    );
    socket.on('disconnect', (reason) => {
      if (reason !== 'io server disconnect') return;
      token = null;
      showLogin(false);
      show('Your 15 minutes are over. Log in again.');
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
        ({ id: deviceId } = await call('POST', '/me/devices', {
          token: installationId,
        }));
        add(`Push is on. This browser is device ${deviceId}`);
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
    if (deviceId) await call('DELETE', `/me/devices/${deviceId}`);
    deviceId = null;
    token = null;
    socket.close();
    showLogin(false);
    show('Not logged in.');
  }),
);
