import React, { Component } from "react";
import axios from "axios";
import OpenSeadragon from "openseadragon";
import "./zoom.css";
import { ui } from "../../shared/config";
import { trackEvent } from "../../analytics";

const IMAGE_BASE_URL = ui.imageBaseURL;

/**
 * Monkey patch OSD to replace default with color.
 */
const getTileUrl = OpenSeadragon.IIIFTileSource.prototype.getTileUrl;
OpenSeadragon.IIIFTileSource.prototype.getTileUrl = function (...args) {
  let res = getTileUrl.call(this, ...args);
  return res.replace("default", "color");
};

class Zoom extends Component {
  constructor(props) {
    super(props);

    this.ref = null; // Ref for OSD mount

    // Full screen status.
    this.isFullScreen = false;

    // OSD functions.
    this.zoomIn = null;
    this.zoomOut = null;
    this.fullScreen = null;
  }

  /**
   * Check to see if url is valid, preventing rendering blank image.
   * @param {string} url - url of info.json fike.
   * @param {number} scaleErrorLevel - level of scale error, if any.
   */
  async fetchTileSource(url, scaleErrorLevel, suppressFailCb = false) {
    const { catchFailureInViewer } = this.props;

    try {
      const scaleFactors = [1, 2, 4, 8];

      if (scaleErrorLevel > scaleFactors.length) {
        throw new Error("No more valid scale levels.");
      }

      const { data: res } = await axios.get(url);
      const { width, height } = res;

      // Modify json response to match
      const root = res["@id"].replace("http://localhost:8080/", "");
      res["@id"] = `${IMAGE_BASE_URL}/tiles/${root}`;
      res.sizes = [{ width, height }];
      res.profile[1].qualities = ["color"];
      res.tiles = [
        {
          height: 256,
          // If tiles errored out a scale factor of 16, we want to cut that down to 8,
          // and so on.
          scaleFactors: scaleErrorLevel
            ? scaleFactors.slice(0, scaleErrorLevel * -1)
            : scaleFactors,
          width: 256,
        },
      ];

      return res;
    } catch (e) {
      console.log(e);
      // suppressFailCb lets the caller try a fallback tile source before giving up on the viewer.
      if (catchFailureInViewer && !suppressFailCb) {
        catchFailureInViewer();
      }
    }
  }

  componentWillUnmount() {
    this.detachWheelGesture();
    if (this.osd) {
      this.osd.destroy();
    }
  }

  /**
   * Capture change in ID from parent, if there is a change remount the OSD component.
   */
  componentDidUpdate(prevProps) {
    if (
      prevProps.id !== this.props.id ||
      prevProps.secret !== this.props.secret
    ) {
      if (this.osd) this.osd.destroy();
      this.setUpOSD();
    }
  }

  /**
   * Set up OSD component.
   * @param {number?} scaleErrorLevel - If an error has been thrown at a previous scale level.
   */
  setUpOSD = async (scaleErrorLevel = 0) => {
    const { id, secret, isPrimary } = this.props;
    // Prefer this image's per-secret tiles (tiles/{id}/{secret}/). The legacy tiles/{id}/ path holds
    // the PRIMARY image's tiles, so fall back to it only for the primary (or when there is no
    // secret). For an alternate or archival slide it would zoom the wrong picture under this
    // slide's caption and alt text; let the viewer fail over to the still image instead.
    const allowLegacy = !secret || isPrimary;
    let res;
    if (secret) {
      res = await this.fetchTileSource(
        `${IMAGE_BASE_URL}/tiles/${id}/${secret}/info.json`,
        scaleErrorLevel,
        allowLegacy
      );
    }
    if (!res && allowLegacy) {
      res = await this.fetchTileSource(
        `${IMAGE_BASE_URL}/tiles/${id}/info.json`,
        scaleErrorLevel
      );
    }
    if (!res) return; // both sources failed; fetchTileSource already signaled catchFailureInViewer

    if (this.ref) {
      this.osd = OpenSeadragon({
        element: this.ref,
        constrainDuringPan: true,
        tileSources: [res],
        navigatorBackground: "#fff",
        showNavigationControl: false,
        immediateRender: false,
        minZoomLevel: 0,
        maxZoomLevel: 8,
        // The wheel is handled by attachWheelGesture, not OSD (CS-79).
        gestureSettingsMouse: { scrollToZoom: false },
      });

      this.osd.addHandler("open", () => {
        const imageBounds = this.osd.world.getItemAt(0).getBounds();
        this.osd.viewport.fitBounds(imageBounds, true);
      });

      // Gestures that zoom by default in OSD. A click that ended a drag (quick=false) is a pan.
      const onZoomGesture = (e) => {
        if (e && e.quick === false) return;
        if (this.trackedZoomId === id) return;
        this.trackedZoomId = id;
        trackEvent("image_zoom", { object_id: String(id) });
      };
      [
        "canvas-scroll",
        "canvas-click",
        "canvas-double-click",
        "canvas-pinch",
      ].forEach((name) => this.osd.addHandler(name, onZoomGesture));
      // canvas-scroll no longer fires (the wheel never reaches OSD), so the gesture reports wheel zooms.
      this.attachWheelGesture(onZoomGesture);

      this.osd.addHandler("tile-load-failed", () => {
        this.osd.destroy();
        this.setUpOSD(scaleErrorLevel + 1);
      });

      // Set up control functions.
      this.zoomIn = () => {
        const zoomTo = Math.max(
          this.osd.viewport.getZoom() + 0.5,
          this.osd.viewport.getZoom() * 2
        );

        this.osd.viewport.zoomTo(
          Math.min(zoomTo, this.osd.viewport.getMaxZoom())
        );
      };

      this.zoomOut = () => {
        const zoomTo = Math.min(
          this.osd.viewport.getZoom() - 0.5,
          this.osd.viewport.getZoom() / 2
        );

        this.osd.viewport.zoomTo(
          Math.max(zoomTo, this.osd.viewport.getMinZoom())
        );
      };

      this.fullScreen = () => {
        this.osd.setFullScreen(!this.isFullScreen);
        this.isFullScreen = !this.isFullScreen;
      };
    }
  };

  /**
   * Natural scroll/zoom on the deep-zoom canvas (CS-79).
   *
   * The wheel over the image zooms toward the cursor; over the blank/letterbox area it scrolls the
   * page. Which one is decided on the first tick of a gesture and held until the wheel pauses for
   * GESTURE_GAP_MS, so a zoom-out keeps zooming as the image shrinks out from under the cursor.
   * Zoom-out stops at the fit ("home") zoom so the image can't shrink away.
   *
   * The listener is capture-phase on the mount element and stops propagation, because OSD's own
   * wheel tracker preventDefaults every wheel (even with scrollToZoom off), which would block the
   * page scroll. It lives on this.ref, which outlives each OSD instance, so it's attached once.
   */
  attachWheelGesture = (onZoom) => {
    this.onWheelZoom = onZoom;
    if (this.onWheel || !this.ref) return;

    const GESTURE_GAP_MS = 150; // a longer pause starts a new gesture
    const ZOOM_STEP = 1.15; // zoom factor per wheel tick

    let mode = null; // "zoom" | "scroll" for the current gesture
    let lastWheelTs = 0;

    this.onWheel = (event) => {
      const viewport = this.osd && this.osd.viewport;
      if (!viewport) return;

      // Keep the wheel from OSD's tracker in both modes.
      event.stopImmediatePropagation();

      const now = performance.now();
      const isNewGesture = now - lastWheelTs > GESTURE_GAP_MS;
      lastWheelTs = now;

      const rect = this.ref.getBoundingClientRect();
      const point = viewport.pointFromPixel(
        new OpenSeadragon.Point(
          event.clientX - rect.left,
          event.clientY - rect.top
        )
      );
      // A trackpad pinch arrives as ctrl+wheel: always zoom, or the browser would zoom the page.
      if (isNewGesture) {
        mode = event.ctrlKey || this.isOverImage(point) ? "zoom" : "scroll";
      }

      if (mode === "scroll") return; // not prevented, so the page scrolls

      event.preventDefault();
      if (!event.deltaY) return; // horizontal scroll: hold the gesture, don't zoom

      const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      const homeZoom = viewport.getHomeZoom();
      if (factor < 1 && viewport.getZoom() * factor <= homeZoom) {
        // Floor at fit: settle on the home view instead of shrinking past it.
        if (viewport.getZoom() > homeZoom) viewport.goHome();
        return;
      }

      viewport.zoomBy(factor, point);
      viewport.applyConstraints();
      if (this.onWheelZoom) this.onWheelZoom();
    };

    this.ref.addEventListener("wheel", this.onWheel, {
      capture: true,
      passive: false,
    });
  };

  detachWheelGesture = () => {
    if (this.ref && this.onWheel) {
      this.ref.removeEventListener("wheel", this.onWheel, { capture: true });
    }
    this.onWheel = null;
  };

  /**
   * Is the viewport point over the image (as opposed to the blank/letterbox area)?
   */
  isOverImage = (point) => {
    const item = this.osd && this.osd.world && this.osd.world.getItemAt(0);
    if (!item) return false;
    const b = item.getBounds();
    return (
      point.x >= b.x &&
      point.x <= b.x + b.width &&
      point.y >= b.y &&
      point.y <= b.y + b.height
    );
  };

  render() {
    const { label, describedById } = this.props;
    return (
      <div
        className="osd-zoom"
        role="group"
        aria-roledescription="Zoomable image"
        aria-label={label || "Zoomable image"}
        aria-describedby={describedById || undefined}
      >
        <div
          className="osd-zoom__view"
          ref={(ref) => {
            if (!this.ref) {
              this.ref = ref;
              this.setUpOSD();
            }
          }}
        >
          {/** OSD controls. */}
          <div className="osd-zoom__button-group">
            <button
              className="osd-zoom__button"
              type="button"
              aria-label="Zoom in"
              onClick={() => {
                if (this.zoomIn) this.zoomIn();
              }}
            >
              <span className="osd-zoom__button-content" aria-hidden="true">
                +
              </span>
            </button>
            <button
              className="osd-zoom__button"
              type="button"
              aria-label="Zoom out"
              onClick={() => {
                if (this.zoomOut) this.zoomOut();
              }}
            >
              <span
                className="osd-zoom__button-content osd-zoom__button-content--minus"
                aria-hidden="true"
              >
                -
              </span>
            </button>
            <button
              className="osd-zoom__button"
              type="button"
              aria-label="Full screen"
              onClick={() => {
                this.fullScreen();
              }}
            >
              <span
                className="osd-zoom__button-content osd-zoom__button-content--full-screen"
                aria-hidden="true"
              >
                <FullScreenIcon />
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}

/**
 * SVG icon for fullscreen.
 */
const FullScreenIcon = () => (
  <svg
    fill="currentColor"
    id="icon--full-screen"
    x="0px"
    y="0px"
    viewBox="0 0 512 512"
    style={{ enableBackground: "new 0 0 512 512" }}
  >
    <g>
      <g>
        <polygon points="68.284,40 165,40 165,0 0,0 0,165 40,165 40,68.284 177,205.284 205.284,177 		" />
      </g>
    </g>
    <g>
      <g>
        <polygon points="205.284,335 177,306.716 40,443.716 40,347 0,347 0,512 165,512 165,472 68.284,472 		" />
      </g>
    </g>
    <g>
      <g>
        <polygon points="347,0 347,40 443.716,40 306.716,177 335,205.284 472,68.284 472,165 512,165 512,0 		" />
      </g>
    </g>
    <g>
      <g>
        <polygon points="472,347 472,443.716 335,306.716 306.716,335 443.716,472 347,472 347,512 512,512 512,347 		" />
      </g>
    </g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
    <g></g>
  </svg>
);

export default Zoom;
