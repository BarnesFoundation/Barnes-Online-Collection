import React from "react";
import { bindActionCreators } from "redux";
import { connect } from "react-redux";
import { closeFilterSet } from "../../../actions/filterSets";
import "./dropdownsApply.css";

const DropdownApply = ({ closeFilterSet, isApply, apply }) => {
  const buttonClass = `btn ${isApply ? "btn--primary" : "btn--disabled"}`;

  return (
    <div className="dropdown-apply-section">
      <div>
        <button
          type="button"
          className={`${buttonClass} dropdown-apply-section__button`}
          onClick={isApply ? apply : null}
          disabled={!isApply}
        >
          Apply
        </button>
      </div>
      <div>
        <button
          type="button"
          className="btn dropdown-apply-section__button dropdown-apply-section__button--cancel"
          onClick={closeFilterSet}
        >
          Cancel
        </button>
      </div>
    </div>
  );
};

const mapDispatchToProps = (dispatch) =>
  bindActionCreators(Object.assign({}, { closeFilterSet }), dispatch);
const ConnectedDropdownApply = connect(null, mapDispatchToProps)(DropdownApply);
export { ConnectedDropdownApply as DropdownApply };
