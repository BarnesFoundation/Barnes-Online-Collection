import React, { Component } from "react";
import { bindActionCreators } from "redux";
import { connect } from "react-redux";
import { SideMenu } from "../../SideMenu/SideMenu";
import { toggleArtistMenu } from "../../../actions/filterSets";

// Set up options for artists radios.
const ARTISTS_RADIOS = {
  ABUNDANCE: "Abundance",
  ALPHABETICAL: "Alphabetical ",
};
const ARTISTS_RADIOS_ARRAY = [
  ARTISTS_RADIOS.ABUNDANCE,
  ARTISTS_RADIOS.ALPHABETICAL,
];

// The two radio buttons of a panel share a name, which must differ from any other panel's.
let artistMenuCount = 0;

/** Sort by last name when every artist has a sorted name, and otherwise by the name as shown. */
const sortByName = (data) => {
  const hasSortedNames = data.every(
    ({ key, sortedName }) => !key || sortedName
  );
  const getName = ({ key, sortedName }) =>
    (hasSortedNames ? sortedName : key) || "";

  return [...data].sort((a, b) => getName(a).localeCompare(getName(b)));
};

export class ArtistSideMenuContent extends Component {
  constructor(props) {
    super(props);

    this.state = {
      artistRadio: ARTISTS_RADIOS.ABUNDANCE,
      data: this.props.data,
    };

    this.radioName = `artist-sort-${(artistMenuCount += 1)}`;
  }

  /**
   * On filter sort change.
   */
  changeSort = (artistRadio) => {
    const { data } = this.props;

    this.setState({
      artistRadio,
      data:
        artistRadio === ARTISTS_RADIOS.ALPHABETICAL
          ? sortByName(data)
          : [...data].sort((a, b) => {
              if (a.doc_count > b.doc_count) return -1;
              if (a.doc_count < b.doc_count) return 1;
              return 0;
            }),
    });
  };

  render() {
    const { render } = this.props;
    const { artistRadio, data } = this.state;

    return (
      <div>
        <div
          className="side-menu__radio-selection-container"
          role="radiogroup"
          aria-label="Sort artists by"
        >
          {ARTISTS_RADIOS_ARRAY.map((value) => {
            const isActive = artistRadio === value;

            let radioTextClassNames = "side-menu__radio-text";
            if (isActive)
              radioTextClassNames = `${radioTextClassNames} side-menu__radio-text--active`;

            return (
              // The menus around this cancel clicks, which would stop the radio button from changing.
              <label
                key={value}
                className="side-menu__radio-container"
                onClick={(e) => e.stopPropagation()}
              >
                <input
                  type="radio"
                  name={this.radioName}
                  className="side-menu__radio visuallyhidden"
                  value={value}
                  checked={isActive}
                  onChange={() => this.changeSort(value)}
                />
                <span className={radioTextClassNames}>{value}</span>
              </label>
            );
          })}
        </div>
        <div className="side-menu__artist-selection-container">
          {render(data)}
        </div>
      </div>
    );
  }
}

/** HOC to wrap artist menu in side menu. */
class ArtistSideMenu extends Component {
  constructor(props) {
    super(props);

    this.state = {
      sto: null, // STO set in setRef.
    };
    this.ref = null;
  }

  /** Cleanup any sTO and dispatch to redux store on unmount. */
  componentWillUnmount() {
    const { sto } = this.state;

    this.props.toggleArtistMenu(false);
    if (sto) clearTimeout(sto);
  }

  render() {
    const { isOpen, closeMenu, children } = this.props;

    return (
      <SideMenu
        isOpen={isOpen}
        closeMenu={() => {
          // Tack on method to scroll ref to top.
          if (this.ref) {
            // Wait for animation to finish.
            this.setState({
              sto: setTimeout(() => {
                if (this.ref) this.ref.scrollTo(0, 0);
              }, 500),
            });
          }
          closeMenu();
        }}
        setRef={(ref) => {
          if (!this.ref) {
            this.ref = ref;
            this.forceUpdate();
          }
        }}
      >
        <div className="side-menu__header">Artists</div>
        {children}
      </SideMenu>
    );
  }
}

const mapDispatchToProps = (dispatch) =>
  bindActionCreators(Object.assign({}, { toggleArtistMenu }), dispatch);
const connectedArtistSideMenu = connect(
  null,
  mapDispatchToProps
)(ArtistSideMenu);

export { connectedArtistSideMenu as ArtistSideMenu };
