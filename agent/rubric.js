'use strict';
// The look-and-fix rubric (gameplan Section 5). Every item is yes/no with a reason. Do not edit a bar to make a run pass.
module.exports = {
  BUDGET: 6, CAP: 10,
  ITEMS: [
    { id: 'on_picture', q: 'Do the graphics sit on the picture (not floating in empty space or covering what matters)?' },
    { id: 'layers', q: 'Are there at least three layers (background/footage, a graphic or text, a foreground accent)?' },
    { id: 'scale_contrast', q: 'Is there strong scale contrast (one big thing, small supporting things)?' },
    { id: 'motion_variety', q: 'Is there more than one kind of motion (for example a push-in plus a text reveal)?' },
    { id: 'safe_zone', q: 'Is all text inside the safe zone and clear of the captions?' },
    { id: 'footage_visible', q: 'Is the footage visible (not buried under graphics)?' },
    { id: 'key_word', q: 'Does the key word appear on the spoken word (checked against the transcript or captions)?' },
    { id: 'not_generic', q: 'Does it avoid the generic template look?' },
    { id: 'one_idea', q: 'Does the scene carry exactly one idea?' },
  ],
};
