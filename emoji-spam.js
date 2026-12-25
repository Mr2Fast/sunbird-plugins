/**
 * @name Emoji Spam
 * @description Creates buttons to spam default reactions or custom text reactions.
 * @author sunbird-plugins
 * @version 1.0.0
 */

const REACTIONS = [
  ":flag_il:",
  ":flag_in:",
  ":star_of_david:",
  ":regional_indicator_g:",
  ":regional_indicator_a:",
  ":regional_indicator_y:",
  ":rainbow:",
  ":rainbow_flag:",
  ":transgender_flag:"
];

let customText = "";

function parseEmoji(str) {
  const match = str.match(/<a?:[^:]+:(\d+)>/);
  return match ? match[1] : str;
}

function createButtons() {
  const container = document.createElement("div");
  container.className = "emoji-spam-buttons";

  const spamBtn = document.createElement("button");
  spamBtn.textContent = "Spam Default";
  spamBtn.onclick = () => {
    REACTIONS.forEach(r => {
      phoenix.channels.reactions.create(parseEmoji(r), { me: true });
    });
  };

  const customBtn = document.createElement("button");
  customBtn.textContent = "Custom Text";
  customBtn.onclick = () => {
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Enter text";
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        customText = input.value;
        input.remove();
        spamCustom();
      }
    };
    container.appendChild(input);
  };

  container.appendChild(spamBtn);
  container.appendChild(customBtn);
  return container;
}

function spamCustom() {
  if (!customText) return;
  
  const letters = {};
  for (let char of customText.toLowerCase()) {
    if ("ab".includes(char)) {
      letters[char] = (letters[char] || 0) + 1;
    }
  }

  const reactions = [];
  for (let char of customText) {
    if ("ab".includes(char.toLowerCase())) {
      if (letters[char.toLowerCase()] > 1) {
        reactions.push(parseEmoji(char));
        reactions.push(parseEmoji(char));
        letters[char.toLowerCase()]--;
      } else {
        reactions.push(parseEmoji(char));
      }
    } else {
      reactions.push(parseEmoji(char));
    }
  }

  reactions.forEach(r => {
    phoenix.channels.reactions.create(r, { me: true });
  });
}

module.exports = {
  name: "Emoji Spam",
  version: "1.0.0",
  onMessageCreate: (message) => {
    const buttons = createButtons();
    message.attachButtons(buttons);
  }
};