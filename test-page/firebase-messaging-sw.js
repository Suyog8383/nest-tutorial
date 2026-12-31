// A service worker: the browser runs this file by itself, also when no tab of
// the page is open. Firebase's code in it shows the notification.
importScripts(
  '/settings.js',
  'https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging-compat.js',
);
firebase.initializeApp(self.settings.firebase);
firebase.messaging();
