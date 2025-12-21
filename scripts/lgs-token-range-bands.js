// =============== Initialization and World Settings ===============
Hooks.once("init", () => {
  console.log("lgs-token-range-bands | Initializing...");

  // Register a world setting to store the distance configuration (the range bands)
  game.settings.register("lgs-token-range-bands", "distanceConfig", {
    name: "Distance Configuration",
    scope: "world",
    config: false,
    type: Object,
    default: []
  });

  // Register a client (world) setting for the default size multiplier.
  // This value is used when a new scene is created to set the "Range Band Multiplier" flag.
  game.settings.register("lgs-token-range-bands", "sizeMultiplier", {
    name: "Size Multiplier",
    hint: "The default value for determining relative size of range bands relative to grid/token size. Change based on expected scale of maps. Recommend values between 5-10. Individual scenes are customizable via Scene Configuration",
    scope: "client",
    config: true,
    default: 1,
    type: Number
  });

  game.settings.register("lgs-token-range-bands", "exceedRangeMessage", {
    name: "Exceeds Range Message",
    hint: "The message to be shown when narrative drag ruler exceeds maximum range",
    scope: "client",
    config: true,
    default: "Exceeds Range",
    type: String
  });

  // Register a settings menu to configure the distance ranges.
  game.settings.registerMenu("lgs-token-range-bands", "distanceConfigMenu", {
    name: "Configure Distance Ranges",
    label: "Configure",
    hint: "Set up the narrative range distance categories.",
    icon: "fas fa-ruler-combined",
    type: DistanceConfigApp,
    restricted: true
  });

  game.settings.register("lgs-token-range-bands", "dragRulerApproximation", {
    name: "Drag Ruler Approximation",
    hint: "When grid type is 'square' attempts to compensate for system Euclidean calculations so that drag ruler approximates range bands on diagonal measurements. This has no effect if scene grid type is not 'Square'.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  // ----------------- Socket Integration -----------------
  game.socket.on("module.lgs-token-range-bands", async (data) => {
    // (Avoid processing our own socket message.)
    if (data.senderId === game.user.id) return;

    if (data.action === "updateMultiplier") {
      const scene = game.scenes.get(data.sceneId);
      if (!scene) return;
      // Only the GM with update permission (typically the scene owner) is allowed to update the scene flag.
      if (scene.testUserPermission(game.user, "UPDATE")) {
        await scene.setFlag("lgs-token-range-bands", "rangeBandMultiplier", data.multiplier);
        ui.notifications.info(`Range Band Multiplier updated to ${data.multiplier} via socket.`);
        // After updating the flag, broadcast a message so that every client forces a refresh.
        game.socket.emit("module.lgs-token-range-bands", {
          action: "multiplierUpdated",
          multiplier: data.multiplier,
          sceneId: data.sceneId,
          senderId: game.user.id
        });
      }
    } else if (data.action === "multiplierUpdated") {
      if (canvas.scene && canvas.scene.id === data.sceneId) {
        // A redraw causes the range bands to be recalculated on next use.
        canvas.draw();
      }
    } else if (data.action === "deleteTemplates" && game.user.isGM) {
      // GM-only action to delete templates by their IDs.
      const scene = game.scenes.get(data.sceneId);
      if (scene) {
        // Filter out IDs that might already have been deleted to prevent errors.
        const existingTemplateIds = data.templateIds.filter(id => scene.templates.has(id));
        if (existingTemplateIds.length > 0) {
          await scene.deleteEmbeddedDocuments("MeasuredTemplate", existingTemplateIds);
        }
      }
    }
  });
  // --------------------------------------------------------
});
// =============== Distance Configuration Dialog (with Drag & Drop and Reset Button) ===============
class DistanceConfigApp extends FormApplication {
  static get defaultOptions() {
    return mergeObject(super.defaultOptions, {
      id: "distance-config",
      title: "Distance Configuration",
      template: "modules/lgs-token-range-bands/templates/distance-config.html",
      width: 500,
      height: "auto",
      closeOnSubmit: true
    });
  }

  getData() {
    // Always return an array for distances—even if empty.
    const distances = game.settings.get("lgs-token-range-bands", "distanceConfig") || [];
    return { distances };
  }

  async _updateObject(event, formData) {
    let distances = [];
    // Ensure values are arrays even if only one row exists.
    if (!Array.isArray(formData.name)) {
      formData.name = [formData.name];
      formData.distance = [formData.distance];
    }
    for (let i = 0; i < formData.name.length; i++) {
      distances.push({ name: formData.name[i], distance: Number(formData.distance[i]) });
    }
    await game.settings.set("lgs-token-range-bands", "distanceConfig", distances);
  }

  activateListeners(html) {
    const wrappedHtml = wrapHtml(html);
    super.activateListeners(wrappedHtml);
    const app = this;
    let dragged = null;

    // Helper: attach HTML5 drag-and-drop events to a row.
    function attachDragEvents(row) {
      row.attr('draggable', true);
      row.on('dragstart', (ev) => {
        dragged = ev.currentTarget;
        $(dragged).addClass('dragging');
      });
      row.on('dragend', (ev) => {
        $(dragged).removeClass('dragging');
        dragged = null;
      });
      row.on('dragover', (ev) => {
        ev.preventDefault();
      });
      row.on('drop', (ev) => {
        ev.preventDefault();
        const target = ev.currentTarget;
        if (dragged && target !== dragged) {
          // Insert the dragged row before the target row.
          $(dragged).insertBefore(target);
          app.setPosition();
        }
      });
    }

    // Attach drag events to all existing rows.
    wrappedHtml.find('.distance-row').each((i, row) => {
      attachDragEvents($(row));
    });

    // Handle the Add Row button.
    wrappedHtml.find('.add-row').click(ev => {
      const newRow = $(`
        <div class="distance-row" style="padding-left:20px; cursor: move; margin-bottom: 5px;" draggable="true">
          <input type="text" name="name" placeholder="Name" value="" style="width:291px; margin-right:5px;">
          <input type="number" name="distance" placeholder="Distance" value="" style="width:146px; margin-right:5px;">
          <i class="fas fa-trash remove-row" style="cursor:pointer;"></i>
        </div>
      `);
      wrappedHtml.find('.distance-rows').append(newRow);
      attachDragEvents(newRow);
      app.setPosition();
    });

    // Handle the Reset Ranges button.
    wrappedHtml.find('.reset-ranges').click(ev => {
      // Define the default ranges.
      const systemDefault = tryGetSystemValues();
      // Remove all rows except the header (assumed to be the first .distance-row).
      const $rowsContainer = wrappedHtml.find('.distance-rows');
      $rowsContainer.find('.distance-row:gt(0)').remove();

      // Append a row for each default range.
      for (let range of systemDefault) {
        const newRow = $(`
          <div class="distance-row" style="padding-left:20px; cursor: move; margin-bottom: 5px;" draggable="true">
            <input type="text" name="name" placeholder="Name" value="${range.name}" style="width:291px; margin-right:5px;">
            <input type="number" name="distance" placeholder="Distance" value="${range.distance}" style="width:146px; margin-right:5px;">
            <i class="fas fa-trash remove-row" style="cursor:pointer;"></i>
          </div>
        `);
        $rowsContainer.append(newRow);
        attachDragEvents(newRow);
      }
      app.setPosition();
    });

    // Handle removal of a row.
    wrappedHtml.on('click', '.remove-row', ev => {
      $(ev.currentTarget).closest('.distance-row').remove();
      app.setPosition();
    });
  }
}

// Initialize the distance configuration if needed.
Hooks.once("ready", async () => {
  let foundryGeneration = game.release.generation;
  if (!game.settings.get("lgs-token-range-bands", "distanceConfig")) {
    await game.settings.set("lgs-token-range-bands", "distanceConfig", []);
  }

  if (foundryGeneration >= 13) {
    handelLibWrapperV13();
  }
  else if (foundryGeneration >=11) {
    handelLibWrapperV12();
  }
});

Hooks.on("canvasReady", () => {
    let foundryGeneration = game.release.generation;
    if(foundryGeneration >= 13) {
    // Select the measurement node you want to observe for Ruler and Token Drag Changes
    const targetNode = document.getElementById('measurement');

    const config = {
        childList: true, subtree: true, attributeFilter: []
    };

    // The callback function that executes when mutations are observed
    const callback = function (mutationsList, observer) {
        // mutationsList is an array of all mutations that occurred.
        for (const mutation of mutationsList) {
            if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
                let rulers = [];
                if (mutation.target.matches(".token-ruler-labels, .distance-ruler-labels")) {
                    let elem = document.getElementById(mutation.target.id);
                    if (elem) {
                        rulers.push(elem);
                    }
                }
                handleFoundryV13Rulers(rulers);
            }
        }
    };

    //Create an observer instance linked to the callback function
    const observer = new MutationObserver(callback);

    //Start observing the target node for configured mutations
    observer.observe(targetNode, config);
  }
});

function handleFoundryV13Rulers(rulers){
    for (let i = 0; i < rulers.length; i++) {
        let rulerSegments = rulers[i].childNodes.length > 0 ? rulers[i].childNodes : rulers[i];
        for (let j = 0; j < rulerSegments.length; j++) {
            let measurements = [];
            measurements.push({
                total: rulerSegments[j].getElementsByClassName("total-measurement")[0]
            })

            measurements.forEach(measurement => {
                if(measurement.total){
                    measurement.total.innerText = setDistanceLabel(null,measurement.total.innerText);
                }
            })
        }
    }
}

// =============== Modify Scene Configuration Dialog ===============
Hooks.on("renderSceneConfig", (app, html, data) => {
  if (app.id && app.id.startsWith("SceneConfig-Scene")) {
    const wrappedHtml = wrapHtml(html);
    const gridTab = wrappedHtml.find('div[data-tab="grid"]');
    // Retrieve the stored Range Band Multiplier (or default to the sizeMultiplier setting)
    const rangeBandMultiplier = app.document.getFlag("lgs-token-range-bands", "rangeBandMultiplier") ||
      game.settings.get("lgs-token-range-bands", "sizeMultiplier");

    // Create the field for Range Band Multiplier.
    const rangeBandMultiplierDiv = $(`
      <hr>
      <b>Configure Narrative Drag Ruler</b><br>      
      <div style="flex:none; font-size:10px"><i>Recommend grid type of <i>Gridless</i> for range bands and narrative drag ruler<br></div>
      <div class="form-group">
        <label>Range Band Multiplier</label>
        <input type="number" name="flags.lgs-token-range-bands.rangeBandMultiplier" value="${rangeBandMultiplier}" step="0.1" style="width:40px;">
      </div>
      <div style="flex:none; font-size:10px"><i>Adjust <i>Range Band Multiplier</i> to set size of range bands per scene.</i></div>
    `);

    gridTab.append(rangeBandMultiplierDiv);

    // Create and append the dropdown for Measurement Display Option.
    const measurementOption = app.document.getFlag("lgs-token-range-bands", "measurementOption") || "narrative";
    const measurementOptionDiv = $(`
      <div class="form-group">
        <label>Measurement Display Option</label>
        <select name="flags.lgs-token-range-bands.measurementOption">
          <option value="narrative" ${measurementOption === "narrative" ? "selected" : ""}>Only show narrative drag ruler</option>
          <option value="addToMeasurements" ${measurementOption === "addToMeasurements" ? "selected" : ""}>Add narrative drag rule to measurment</option>
          <option value="numeric" ${measurementOption === "numeric" ? "selected" : ""}>Don't show narrative drag ruler</option>
        </select>
      </div>
    `);

    gridTab.append(measurementOptionDiv);

    // ----------------- Always use socket-based update -----------------
    // Regardless of whether the current GM has update permission, any change
    // to the multiplier input sends a socket event so that the designated GM
    // (scene owner) can update the flag.
    rangeBandMultiplierDiv.find('input[name="flags.lgs-token-range-bands.rangeBandMultiplier"]').on('change', function (ev) {
      ev.preventDefault();
      const newMultiplier = Number($(this).val());
      game.socket.emit("module.lgs-token-range-bands", {
        action: "updateMultiplier",
        multiplier: newMultiplier,
        sceneId: app.object.id,
        senderId: game.user.id
      });
      //ui.notifications.info("Requested update to Range Band Multiplier via socket.");
    });
    // -------------------------------------------------------------------------
  }
});

// =============== On Scene Creation: Set Default Range Band Multiplier Flag ===============
Hooks.on("createScene", async (scene, options, userId) => {
  // When a new scene is created, if no Range Band Multiplier flag is present,
  // set it to the value stored in the world setting "sizeMultiplier".
  const existing = scene.getFlag("lgs-token-range-bands", "rangeBandMultiplier");
  if (existing === undefined) {
    const defaultMultiplier = game.settings.get("lgs-token-range-bands", "sizeMultiplier");
    await scene.setFlag("lgs-token-range-bands", "rangeBandMultiplier", defaultMultiplier);
  }
});

// =============== Update Measured Templates When the Scene's Multiplier Changes ===============
Hooks.on("updateScene", async (scene, updateData, options, userId) => {
  // Only act if the active scene is updated and the multiplier flag is being changed
  if (canvas.scene && scene.id === canvas.scene.id && updateData.flags && updateData.flags["lgs-token-range-bands"] && updateData.flags["lgs-token-range-bands"].rangeBandMultiplier !== undefined) {
    const newMultiplier = updateData.flags["lgs-token-range-bands"].rangeBandMultiplier;
    // Find all measured templates that are part of our range bands (they have a baseDistance property stored in flags)
    const templates = canvas.scene.templates.filter(t => t.flags["lgs-token-range-bands"]?.baseDistance !== undefined);
    const updates = templates.map(t => {
      const baseDistance = t.flags["lgs-token-range-bands"].baseDistance;
      return {
        _id: t.id,
        distance: baseDistance * newMultiplier
      };
    });
    if (updates.length > 0) {
      await canvas.scene.updateEmbeddedDocuments("MeasuredTemplate", updates);
    }
  }
});

// =============== Token HUD Button for Range Bands ===============
Hooks.on("renderTokenHUD", (hud, html, tokenData) => {
  const wrappedHtml = wrapHtml(html);
  
  // 2. Get the token object safely
  const token = canvas.tokens.get(tokenData._id);
  if (!token) return;

  // Create the HUD button
  const btn = $(`
    <div class="control-icon" title="Toggle Range Bands">
      <i class="fa-regular fa-scrubber"></i>
    </div>
  `);

  btn.click(async (event) => {
    event.preventDefault();

    // Look for existing range-band templates
    const existing = canvas.scene.templates.filter(t =>
      t.getFlag("lgs-token-range-bands", "tokenId") === token.id
    );

    if (existing.length > 0) {
      const ids = existing.map(t => t.id);
      if (game.user.isGM) {
        await canvas.scene.deleteEmbeddedDocuments("MeasuredTemplate", ids);
      } else {
        game.socket.emit("module.lgs-token-range-bands", {
          action: "deleteTemplates",
          templateIds: ids,
          sceneId: canvas.scene.id,
          senderId: game.user.id
        });
      }
      return;
    }

    const multiplier = getCurrentMultiplier();

    const centerX = token.center.x;
    const centerY = token.center.y;
    
    const color = "#0000FF";
    const config = game.settings.get("lgs-token-range-bands", "distanceConfig") || [];
    const sortedDistances = config.map(item => item.distance).sort((a, b) => a - b);
    const distances = sortedDistances.map(d => d * multiplier);
    const colors = ["#C75153", "#D3BE82", "#BBD8AB", "#63856B", "#7aa384", "#95c7a1", "#aae3b8", "#c8fad4", "#9df5b2"];

    const templatesToCreate = [];

    // Create templates from outermost inwards
    for (let i = distances.length - 1; i >= 0; i--) {
      templatesToCreate.push({
        t: "circle",
        x: centerX,
        y: centerY,
        distance: distances[i],
        direction: 0,
        borderColor: color,
        fillColor: colors[i] || "#ffffff",
        flags: {
          "lgs-token-range-bands": {
            tokenId: token.id,
            rangeIndex: i,
            baseDistance: sortedDistances[i]
          }
        },
        ruler: {
          text: distances[i]
        }
      });
    }

    if (templatesToCreate.length > 0) {
      await canvas.scene.createEmbeddedDocuments("MeasuredTemplate", templatesToCreate);
    }
  });

  // 5. Append to the right column of the HUD
  wrappedHtml.find(".right").append(btn);
});

// =============== Remove Range Band Templates When a Token Moves ===============
Hooks.on("updateToken", async (tokenDocument, updateData, options, userId) => {
  // Only the primary GM should handle the deletion to avoid race conditions and permission errors
  if (!game.user.isGM) return;

  // Only act if the token's position changes.
  const positionChanged = ("x" in updateData) || ("y" in updateData);
  if (!positionChanged) return;

  // Find all range-band templates tied to this token on the current scene.
  const existingTemplates = canvas.scene.templates.filter(t =>
    t.flags["lgs-token-range-bands"]?.tokenId === tokenDocument.id
  );
  if (!existingTemplates.length) return;

  // Delete the templates.
  const idsToDelete = existingTemplates.map(t => t.id);
  await canvas.scene.deleteEmbeddedDocuments("MeasuredTemplate", idsToDelete);
});

// =============== Remove Range Band Templates When a Token is Deleted ===============
Hooks.on("deleteToken", async (tokenDocument, options, userId) => {
  // Only the primary GM should handle the deletion to avoid race conditions.
  if (!game.user.isGM) return;

  // Find all range-band templates tied to this token on the current scene.
  const existingTemplates = canvas.scene.templates.filter(t =>
    t.flags["lgs-token-range-bands"]?.tokenId === tokenDocument.id
  );
  if (!existingTemplates.length) return;

  // Delete the templates.
  const idsToDelete = existingTemplates.map(t => t.id);
  await canvas.scene.deleteEmbeddedDocuments("MeasuredTemplate", idsToDelete);
});

function handelLibWrapperV12() {

   // handle the ruler in v11 and v12
   libWrapper.register(
    "lgs-token-range-bands",
    "Ruler.prototype._getSegmentLabel",
    function (wrapped, ...args) {
      // Call the original method to get the label which includes the measured distance.
      const originalLabel = wrapped(...args);
      const segment = args[0];
      return setDistanceLabel(segment, originalLabel);
    },
    "WRAPPER"
  );
  
  //handle templates in v11 and v12
  libWrapper.register(
  "lgs-token-range-bands",
  "MeasuredTemplate.prototype._refreshRulerText",
  function (wrapped, ...args) {
      // Call the original method to get the label which includes the measured distance.
      const wrappedResult = wrapped(...args);
      const templates = canvas.templates.placeables;
      handelTemplateLabels(templates);
      return wrappedResult;
    },
    "WRAPPER"
  );
}

function handelLibWrapperV13() {
 //handle templates in v13
 libWrapper.register(
    "lgs-token-range-bands", 
    "foundry.canvas.placeables.MeasuredTemplate.prototype._refreshRulerText", 
    async function (wrapped, ...args) {
      let wrappedResult = await wrapped(...args);    
      let templatesArrays = game.canvas.templates.children

      for (let rootTemplate of templatesArrays) {
        handelTemplateLabels(rootTemplate.children);
      }
      return wrappedResult;
    },
    "WRAPPER"
  );
}

function handelTemplateLabels(templates){
  for (let template of templates) {
    if (template.ruler.text && template.ruler.text.split("\n").length === 1) {
      template.ruler.text = setDistanceLabel(null, template.ruler.text);
    }
  }
}

function setDistanceLabel(segment, baseMeasurmentText) {
    const measurementOption = canvas.scene?.getFlag("lgs-token-range-bands", "measurementOption") || "addToMeasurements";
    let measuredDistance = parseFloat(baseMeasurmentText.match(/([\d.]+)/)?.[1] || 0);
    const distances = game.settings.get("lgs-token-range-bands", "distanceConfig");
    const exceedsRangeMessage = game.settings.get("lgs-token-range-bands", "exceedRangeMessage");
    let narrativeLabel = exceedsRangeMessage;

    // Retrieve the Range Band Multiplier from the active scene (default to 1 if not set).
    const multiplier = getCurrentMultiplier();

    // Get the drag ruler approximation setting.
    const useApprox = game.settings.get("lgs-token-range-bands", "dragRulerApproximation");
    const activeScene = game.scenes.active;
    const gridtype = activeScene.grid.type;
  if (useApprox && gridtype == 1) {
    let angleAdjustment = 1;
    if (segment && segment.ray) {
      const dx = Math.abs(segment.ray.dx);
      const dy = Math.abs(segment.ray.dy);
      if (dx !== 0 || dy !== 0) {
        const angle = Math.atan2(dy, dx);
        const diff = Math.min(angle, Math.abs(Math.PI / 2 - angle));
        const t = diff / (Math.PI / 4);
        angleAdjustment = 1 - t * (1 - 0.71875);
      }
    }
    for (let { name, distance } of distances.sort((a, b) => a.distance - b.distance)) {
      const effectiveThreshold = distance * multiplier * angleAdjustment;
      if (measuredDistance <= effectiveThreshold) {
        narrativeLabel = name;
        break;
      }
    }
  } 
  else {
    for (let { name, distance } of distances.sort((a, b) => a.distance - b.distance)) {
      const effectiveThreshold = distance * multiplier;
      if (measuredDistance <= effectiveThreshold) {
        narrativeLabel = name;
        break;
      }
    }
  }

  if (segment && segment.label){
    let exceedRange = (narrativeLabel == exceedsRangeMessage);
    segment.label._tintRGB = exceedRange ? 721024 : 16777215  // Dark red and white
  }

  switch (measurementOption) {
    case "addToMeasurements":
      return `${baseMeasurmentText}\n${narrativeLabel}`;
    case "narrative":
      return narrativeLabel;
    default:
      return baseMeasurmentText
  }
}

function tryGetSystemValues() {
  const mongooseTraveler2e = [
    { name: "Adjacent/Dogfighting (<1km)", distance: 1 },
    { name: "Close/Dogfighting (1-10km)", distance: 2 },
    { name: "Short(+1) (11-1250km)", distance: 4 },
    { name: "Medium (1251-10 000km)", distance: 9 },
    { name: "Long(-2) (10 001-25 000km)", distance: 19 },
    { name: "Very Long(-4) (25 001-50 000km)", distance: 44 },
    { name: "Distant(-6) (50 001km or more)", distance: 94 },
  ];
  const fallbackConfiguration = [
    { name: "Short Range", distance: 2 },
    { name: "Medium Range", distance: 5 },
    { name: "Long Range", distance: 10 },
    { name: "Extreme Range", distance: 20 }
  ];
  const systemId = game.system.id; 

  switch(systemId)
  {
    case "mgt2e":
      return mongooseTraveler2e;
    default:
      return fallbackConfiguration;
  }
}

function wrapHtml(html){
  let foundryGeneration = game.release.generation;
  if(foundryGeneration >= 13)
    return $(html)
  
  return html;
}

function getCurrentMultiplier() {
    const sceneMultiplier = canvas.scene.getFlag("lgs-token-range-bands", "rangeBandMultiplier");
    const settingMultiplier = game.settings.get("lgs-token-range-bands", "sizeMultiplier");
    const multiplier = sceneMultiplier ?? settingMultiplier ?? 1;
    return multiplier
}