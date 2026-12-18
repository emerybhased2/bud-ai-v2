document.getElementById('contact-form').addEventListener('submit', e => {
  e.preventDefault();
  document.getElementById('status').textContent = 'Thanks! We will be in touch.';
});
