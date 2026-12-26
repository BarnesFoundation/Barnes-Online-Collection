import React from "react";
import { render, unmountComponentAtNode } from "react-dom";
import { Provider } from "react-redux";
import { Route, Router } from "react-router-dom";
import { createMemoryHistory } from "history";

import RouteSwitcher from "./routeSwitcher";
import routeWrapper from "./routeWrapper";
import { configureStore } from "./store";

jest.mock(
  "./components/LandingPage/LandingPage",
  () =>
    function LandingPage() {
      return <div id="landing" />;
    }
);
jest.mock("./components/TourPage/TourPage", () => () => null);
jest.mock("./components/ArtObjectPage/ArtObjectPage", () => () => null);
jest.mock("./components/Footer/Footer", () => ({ Footer: () => null }));
jest.mock(
  "./components/ArtObjectPageComponents/ArtObjectPageShell",
  () =>
    function ArtObjectPageShell({ slug, requestObjectId }) {
      return <div id="object">{`${requestObjectId}:${slug}`}</div>;
    }
);

const WORK = "/objects/6608/Untitled/";
const OTHER_WORK = "/objects/5047/Andiron/";

describe("browser history with a work open over the landing page", () => {
  let container;
  let history;
  let store;

  // Not wrapped in act(): it batches the store updates, and the browser's Back button does not.
  const open = (pathname) =>
    history.push({
      pathname,
      state: { isModal: true, modalPreviousLocation: "/" },
    });
  const back = () => history.goBack();
  const forward = () => history.goForward();
  const shown = () => container.querySelector("#object")?.textContent;
  const isOpen = () => store.getState().modal.modalIsOpen;

  beforeEach(() => {
    container = document.createElement("div");
    history = createMemoryHistory();
    store = configureStore();
    render(
      <Provider store={store}>
        <Router history={history}>
          <Route component={routeWrapper(RouteSwitcher)} />
        </Router>
      </Provider>,
      container
    );
  });

  afterEach(() => {
    unmountComponentAtNode(container);
  });

  it.each(["ensemble", "visually-similar"])(
    "goes back from the %s tab to the information tab",
    (tab) => {
      open(WORK);
      open(`${WORK}${tab}`);
      expect(shown()).toBe(`6608:${tab}`);

      back();
      expect(history.location.pathname).toBe(WORK);
      expect(shown()).toBe("6608:");
      expect(isOpen()).toBe(true);

      forward();
      expect(shown()).toBe(`6608:${tab}`);
    }
  );

  it("goes back from the information tab to the tab before it", () => {
    open(WORK);
    open(`${WORK}visually-similar`);
    open(WORK);

    back();
    expect(history.location.pathname).toBe(`${WORK}visually-similar`);
    expect(shown()).toBe("6608:visually-similar");
  });

  it("goes back from a visually similar work to the first work", () => {
    open(WORK);
    open(`${WORK}visually-similar`);
    open(OTHER_WORK);
    expect(shown()).toBe("5047:");

    back();
    expect(history.location.pathname).toBe(`${WORK}visually-similar`);
    expect(shown()).toBe("6608:visually-similar");
  });

  it("opens each tab at the top", () => {
    const modal = () => container.querySelector(".component-modal");
    open(WORK);
    modal().scrollTop = 500;
    open(`${WORK}ensemble`);
    expect(modal().scrollTop).toBe(0);

    modal().scrollTop = 500;
    back();
    expect(modal().scrollTop).toBe(0);
  });

  it("closes the work when going back to the landing page", () => {
    open(WORK);
    back();
    expect(history.location.pathname).toBe("/");
    expect(shown()).toBeUndefined();
    expect(isOpen()).toBe(false);
    expect(container.querySelector("#landing")).not.toBeNull();
  });
});
