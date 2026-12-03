// Tailwind build for the trainer pages (index, bar, cocktails, menu).
// `npm run build:css` → assets/css/tailwind.css (committed, so the site needs no build step to run).
// `npm run dev` rebuilds it automatically while you edit.
// Login, profile and admin pages do not use Tailwind (they have their own CSS).
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './index.html', './bar.html', './cocktails.html', './menu.html',
    './assets/js/*.js', './assets/js/core/**/*.js', './assets/js/ui/**/*.js', './assets/js/modes/**/*.js'
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'sans-serif'],
        serif: ['"Cinzel"', 'serif']
      },
      colors: {
        wine: { 700: '#4a1122', 600: '#731932', 500: '#9b2241' }
      }
    }
  }
};
