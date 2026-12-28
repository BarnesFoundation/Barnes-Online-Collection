import React from "react";
import { render, unmountComponentAtNode } from "react-dom";
import { act } from "react-dom/test-utils";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { Helmet } from "react-helmet";

import LandingPage from "./LandingPage";
import { configureStore } from "../../store";
import { modalHide, modalShow } from "../../actions/modal";
import { META_TITLE, SET_OBJECT } from "../../constants";

jest.mock("../../actions/objects", () => ({
  getAllObjects: () => ({ type: "TEST_GET_ALL_OBJECTS" }),
}));
jest.mock("../SiteHeader/SiteHeader", () => ({ SiteHeader: () => null }));
jest.mock("../CollectionFilters/CollectionFilters", () => () => null);
jest.mock("../ArtObjectGrid/ArtObjectGrid", () => () => null);
jest.mock("../Footer/Footer", () => ({ Footer: () => null }));

describe("homepage title", () => {
  let container;
  let store;

  const dispatch = (action) => act(() => void store.dispatch(action));
  const title = () => Helmet.peek().title;

  beforeEach(() => {
    container = document.createElement("div");
    store = configureStore();
    act(() => {
      render(
        <Provider store={store}>
          <MemoryRouter>
            <LandingPage />
          </MemoryRouter>
        </Provider>,
        container
      );
    });
  });

  afterEach(() => {
    unmountComponentAtNode(container);
  });

  it("names the work while it is open, and the homepage again once it closes", () => {
    expect(title()).toBe(META_TITLE);

    dispatch(modalShow());
    dispatch({
      type: SET_OBJECT,
      payload: { id: 5198, title: "The Card Players", people: "Paul Cézanne" },
    });
    expect(title()).toBe(`${META_TITLE} — Paul Cézanne: The Card Players`);

    dispatch(modalHide());
    expect(title()).toBe(META_TITLE);
  });
});
