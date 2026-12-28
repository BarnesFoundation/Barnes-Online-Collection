import React from "react";
import { connect } from "react-redux";
import FilterTag from "./FilterTag";

const CollectionFiltersApplied = ({
  ordered,
  orderedAdvanced,
  objectsCount,
  isSearchPending,
}) => {
  const mergedOrders = [
    ...ordered,
    ...orderedAdvanced.map((order) => ({ ...order, isAdvanced: true })), // So we know that this is an advanced filter.
  ].sort((orderA, orderB) => orderA.index - orderB.index); // Sort by index key.

  const hasFilters = Boolean(ordered.length || orderedAdvanced.length);
  const count =
    hasFilters && objectsCount && !isSearchPending
      ? `${objectsCount} Results`
      : "";

  return (
    <React.Fragment>
      {/** Always on the page, because screen readers only announce changes to a region they know. */}
      <div className="visuallyhidden" role="status">
        {hasFilters && objectsCount === 0 && !isSearchPending
          ? "No results"
          : count}
      </div>
      {hasFilters && (
        <div className="applied-filter-tags-container-wrap">
          <div className="applied-filter-tags-container">
            {mergedOrders.map((filter) => (
              <FilterTag
                advancedFilter={Boolean(filter.isAdvanced)}
                key={filter.index}
                filter={filter}
              />
            ))}
          </div>
          <div
            className="applied-filter-tags-container-wrap__count"
            aria-hidden="true"
          >
            {count}
          </div>
        </div>
      )}
    </React.Fragment>
  );
};

const mapStateToProps = (state) => ({
  ordered: state.filters.ordered,
  orderedAdvanced: Object.values(state.filters.advancedFilters)
    .flatMap((value) => Object.values(value))
    .filter((value) => !value.isHiddenTag),
  objectsCount: state.objectsQuery.lastIndex,
  isSearchPending: state.objectsQuery.isPending,
});

export default connect(mapStateToProps)(CollectionFiltersApplied);
