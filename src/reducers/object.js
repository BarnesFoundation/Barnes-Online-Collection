import * as ActionTypes from "../constants";
import { parseObject } from "../shared/utils";

const object = (state = {}, action) => {
  switch (action.type) {
    case ActionTypes.SET_OBJECT:
      return parseObject(action.payload);
    case ActionTypes.CLEAR_OBJECT:
      return {};
    // Keyed by id: the page only trusts the flag when it names the object being asked for, so a
    // stale one left by an earlier URL cannot stand in for an object that is still loading.
    case ActionTypes.SET_OBJECT_NOT_FOUND:
      return { notFoundId: action.payload };
    default:
      return state;
  }
};

export default object;
