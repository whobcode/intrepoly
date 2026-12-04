// Board center logo cycling from whobcode/logos repository

let logos = [];
let currentLogoIndex = 0;
let cycleInterval = null;

export async function initBoardLogoCycling() {
  // The logo sits in its own slot above the turn controls in the board center
  const logoDiv = document.getElementById('board-logo-slot');
  if (!logoDiv || logoDiv.dataset.ready) return;
  logoDiv.dataset.ready = '1';

  // Fetch logos from whobcode/logos repository
  try {
    const response = await fetch('https://api.github.com/repos/whobcode/logos/contents/', {
      headers: { 'Accept': 'application/vnd.github.v3+raw' }
    });

    if (!response.ok) {
      console.warn('Failed to fetch logos from GitHub');
      return;
    }

    const files = await response.json();
    logos = files
      .filter(file => /\.(png|jpg|jpeg|gif|svg)$/i.test(file.name))
      .map(file => ({
        name: file.name,
        url: `https://raw.githubusercontent.com/whobcode/logos/main/${file.name}`
      }));

    if (logos.length === 0) {
      console.warn('No image files found in whobcode/logos');
      return;
    }

    // Display first logo and start cycling
    displayLogo(logoDiv, 0);
    startCycling(logoDiv);
  } catch (error) {
    console.warn('Error initializing board logo cycling:', error);
  }
}

function displayLogo(container, index) {
  if (logos.length === 0) return;
  const logo = logos[index % logos.length];
  const img = document.createElement('img');
  img.src = logo.url;
  img.alt = 'whoBmonopoly';
  container.replaceChildren(img);
}

function startCycling(container) {
  if (cycleInterval) clearInterval(cycleInterval);

  cycleInterval = setInterval(() => {
    currentLogoIndex = (currentLogoIndex + 1) % logos.length;
    displayLogo(container, currentLogoIndex);
  }, 15000); // Change every 15 seconds
}

export function stopLogoCycling() {
  if (cycleInterval) {
    clearInterval(cycleInterval);
    cycleInterval = null;
  }
}
