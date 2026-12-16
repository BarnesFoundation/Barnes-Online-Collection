/* What the object fetch does when the search comes back without the object: the page needs a
 * flag it can tell apart from "still loading", since both leave the object empty. */

// The module makes a cancel token at import time, so the mock has to carry one.
jest.mock("axios", () => ({
  get: jest.fn(),
  post: jest.fn(),
  isCancel: () => false,
  CancelToken: { source: () => ({ token: {}, cancel: jest.fn() }) },
}));
const axios = require("axios");

const { getObject } = require("./object");
const objectReducer = require("../reducers/object").default;
const { SET_OBJECT, SET_OBJECT_NOT_FOUND } = require("../constants");

const hits = (...ids) => ({
  data: {
    hits: {
      // An object, not a number, on this Elasticsearch — the shape the old zero check missed.
      total: { value: ids.length, relation: "eq" },
      hits: ids.map((id) => ({
        _id: String(id),
        _source: { title: `Object ${id}` },
      })),
    },
  },
});

const dispatched = async (response) => {
  axios.get = jest.fn().mockResolvedValue(response);
  const calls = [];
  await getObject(7069)((action) => calls.push(action));
  return calls;
};

test("sets the object when the search returns it", async () => {
  const calls = await dispatched(hits(7069));
  expect(calls.map((a) => a.type)).toEqual([SET_OBJECT]);
  expect(calls[0].payload.title).toBe("Object 7069");
});

test("flags not found when the search returns nothing", async () => {
  const calls = await dispatched(hits());
  expect(calls).toEqual([{ type: SET_OBJECT_NOT_FOUND, payload: 7069 }]);
});

test("flags not found when the search returns only other objects", async () => {
  const calls = await dispatched(hits(1234));
  expect(calls).toEqual([{ type: SET_OBJECT_NOT_FOUND, payload: 7069 }]);
});

test("the reducer keeps the id the flag refers to", () => {
  const state = objectReducer(
    {},
    { type: SET_OBJECT_NOT_FOUND, payload: 7069 }
  );
  expect(state).toEqual({ notFoundId: 7069 });
});
