const form = document.querySelector('form');
const input = document.getElementById('server');
const error = document.getElementById('error');
void window.stageSettings.get().then((value) => { if (value) input.value = value; });
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.textContent = '';
  try {
    const result = await window.stageSettings.save(input.value);
    if (result.error) error.textContent = result.error;
  } catch {
    error.textContent = 'Die Verbindung konnte nicht geöffnet werden.';
  }
});
